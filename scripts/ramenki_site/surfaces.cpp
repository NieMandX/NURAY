// Sample the highest triangle at each grid point. X/Z are in metres, Y is up.
// Input is a stream of float32 vertex triples; empty cells stay NaN.
#include <algorithm>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <vector>

int main(int argc, char **argv) {
    if (argc != 5) return 1;
    const int size = std::atoi(argv[1]);
    const double step = std::atof(argv[2]);
    const double x0 = std::atof(argv[3]), z0 = std::atof(argv[4]);
    if (size <= 0 || step <= 0) return 1;
    std::vector<float> grid(size * size, NAN);
    float face[9];
    while (std::fread(face, sizeof(float), 9, stdin) == 9) {
        const double ax = face[0], az = face[2], bx = face[3], bz = face[5];
        const double cx = face[6], cz = face[8];
        const double dx1 = bx-ax, dx2 = cx-ax, dz1 = bz-az, dz2 = cz-az;
        const double det = dx1*dz2 - dx2*dz1;
        if (std::abs(det) < 1e-5) continue;
        const int left = std::max(0, int(std::ceil((std::min({ax,bx,cx})-x0)/step)));
        const int right = std::min(size-1, int(std::floor((std::max({ax,bx,cx})-x0)/step)));
        const int top = std::max(0, int(std::ceil((std::min({az,bz,cz})-z0)/step)));
        const int bottom = std::min(size-1, int(std::floor((std::max({az,bz,cz})-z0)/step)));
        for (int i=top; i<=bottom; ++i) {
            for (int j=left; j<=right; ++j) {
                const double x=x0+j*step-ax, z=z0+i*step-az;
                const double b=(x*dz2-z*dx2)/det, c=(dx1*z-dz1*x)/det;
                if (b < -1e-5 || c < -1e-5 || b+c > 1+1e-5) continue;
                const float y=face[1]+b*(face[4]-face[1])+c*(face[7]-face[1]);
                float &highest=grid[i*size+j];
                if (!std::isfinite(highest) || y>highest) highest=y;
            }
        }
    }
    return std::fwrite(grid.data(), sizeof(float), grid.size(), stdout)==grid.size() ? 0 : 1;
}
