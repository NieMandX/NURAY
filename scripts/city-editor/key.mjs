// Run locally with a new filename outside the repository. Only the public key is printed.
import {generateKeyPairSync} from 'node:crypto';
import {writeFileSync} from 'node:fs';

const [id,path]=process.argv.slice(2);
if(!path||!/^([a-z0-9]{16,32})$/.test(id))throw Error('Usage: node key.mjs FUNCTION_ID NEW_PRIVATE_FILE');
const {privateKey,publicKey}=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
const encode=(key,type)=>key.export({type,format:'der'}).toString('base64');
writeFileSync(path,'nuray1.'+id+'.'+encode(privateKey,'pkcs8')+'\n',{mode:0o600,flag:'wx'});
console.log(encode(publicKey,'spki'));
