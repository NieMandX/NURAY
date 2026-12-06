"""Check the forecourt profiles and an unobstructed descent on the final mesh."""
import argparse
import numpy as np
from grade_greenwich import ORIGIN, arrays, read, write

def nearby_meshes(root):
    full=root/"canonical/full"
    lands={}
    for c in read(full/"scene.json")["chunks"]:
        if c["name"] not in {"roadbed_flat","land","roadbed_tunnel_descent","roadbed_tunnel","building"}:
            continue
        v,ix=arrays(full,c)
        xyz=v[:,:3].astype(float)
        local=np.max(np.abs(xyz[:,[0,2]]-ORIGIN),axis=1)<65
        lands.setdefault(c["name"],[]).append(xyz[ix[local[ix].any(axis=1)]])
    return {name:np.concatenate(ts) for name,ts in lands.items()}

def heights(meshes,name,offset):
    tri=meshes[name]
    q=ORIGIN+offset
    p=tri[:,:,[0,2]]
    keep=((p.min(1)<=q)&(p.max(1)>=q)).all(1)
    p=p[keep];tri=tri[keep]
    a,b,d=p[:,1]-p[:,0],p[:,2]-p[:,0],q-p[:,0]
    def cross(a,b):
        return a[:,0]*b[:,1]-a[:,1]*b[:,0]
    det=cross(a,b);det[abs(det)<1e-10]=np.nan
    u,v=cross(d,b)/det,cross(a,d)/det
    inside=(u>=-1e-7)&(v>=-1e-7)&(u+v<=1.0000001)
    y=tri[:,:,1]
    return (y[:,0]+u*(y[:,1]-y[:,0])+v*(y[:,2]-y[:,0]))[inside]

def inspect(root):
    meshes=nearby_meshes(root)
    def elevation(p):
        for name in ("land","roadbed_flat"):
            h=heights(meshes,name,p)
            if len(h):
                return max(h)
        raise ValueError(f"No finished surface at {p}")
    cross=np.array([elevation([x,16]) for x in np.linspace(17,26,37)])
    diagonal=np.array([elevation([7+24*t,2+11*t]) for t in np.linspace(0,1,61)])
    ramp=[];headroom=[]
    for z in np.arange(19.,31.25,.25):
        xy=[22.3+(z-19)*.184,z]
        floor=heights(meshes,"roadbed_tunnel_descent",xy)
        if not len(floor) or len(heights(meshes,"land",xy)):
            raise ValueError(f"Uncovered ramp required at {xy}")
        ramp.append(floor[0])
        roof=heights(meshes,"building",xy)
        if len(roof):
            headroom.append(max(roof)-floor[0])
    buried=[elevation(xy)-max(heights(meshes,"roadbed_tunnel",xy)) for xy in ([20,9],[14,-5])]
    return dict(profile9mDrop=round(cross[0]-cross[-1],3),profile9mRange=round(np.ptp(cross),3),
                diagonalRange=round(np.ptp(diagonal),3),portalSamples=len(ramp),
                firstRampHeight=round(ramp[0],3),lastRampHeight=round(ramp[-1],3),
                minimumCanopyClearance=round(min(headroom),3),rampBacktracks=int(sum(np.diff(ramp)<-.002)),
                twoUndergroundClearances=np.round(buried,2).tolist(),cameraHeight=round(elevation([0,0])+1.65,3))

def verify(source,output):
    before,after=inspect(source),inspect(output)
    if after["profile9mRange"]>.18 or after["diagonalRange"]>.3 or after["rampBacktracks"]:
        raise ValueError(("Profile has a local break",after))
    if after["minimumCanopyClearance"]<2.1 or min(after["twoUndergroundClearances"])<2.2:
        raise ValueError(("Clearance failed",after))
    proof=read(output/"greenwich-grade.json")
    proof.update(before=before,after=after)
    write(output/"greenwich-grade.json",proof)
    return proof

if __name__=="__main__":
    from pathlib import Path
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("source",type=Path);p.add_argument("destination",type=Path)
    args=p.parse_args()
    print(verify(args.source,args.destination))
