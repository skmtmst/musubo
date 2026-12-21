#!/usr/bin/env python3
"""Move the exact prepared outputs between runners and verify every restored byte."""
import argparse
import hashlib
import io
import json
from pathlib import Path
import subprocess
import tarfile


def transfer(mode, workspace, temp_root, archive, expected_sha=None):
    workspace, temp_root = Path(workspace).resolve(), Path(temp_root).resolve()
    if mode == 'pack':
        revision = subprocess.check_output(['git','rev-parse','HEAD'],cwd=workspace,text=True).strip()
        roots = [('workspace/apps/web/out',workspace/'apps/web/out'),('tmp/head-out',temp_root/'head-out')]
        roots += [('workspace/'+str(p.relative_to(workspace)),p) for p in sorted((workspace/'packages').glob('*/dist'))]
        roots += [('tmp/'+p.name,p) for p in [temp_root/'detail-out',temp_root/'base/apps/web/out'] if p.is_dir()]
        # Base keeps its original path, because the server reads /tmp/base/apps/web/out.
        roots = [('tmp/base/apps/web/out' if name=='tmp/out' else name,p) for name,p in roots]
        if not all(p.is_dir() for _,p in roots[:2]):raise ValueError('Required head outputs missing')
        manifest={'sha':revision,'roots':[name for name,_ in roots],'files':{}}
        with tarfile.open(archive,'w') as bundle:
            for prefix,directory in roots:
                for path in sorted(directory.rglob('*')):
                    if path.is_symlink():raise ValueError(f'Unexpected build symlink: {path}')
                    if not path.is_file():continue
                    name=prefix+'/'+str(path.relative_to(directory))
                    manifest['files'][name]=hashlib.sha256(path.read_bytes()).hexdigest()
                    bundle.add(path,arcname=name,recursive=False)
            data=json.dumps(manifest,sort_keys=True).encode();member=tarfile.TarInfo('manifest.json');member.size=len(data);bundle.addfile(member,io.BytesIO(data))
        return
    with tarfile.open(archive) as bundle:
        manifest=json.load(bundle.extractfile('manifest.json'))
        if not expected_sha or manifest['sha']!=expected_sha:raise ValueError('Build revision mismatch')
        for name in manifest['roots']:
            parts=Path(name).parts
            if '..' in parts or parts[0] not in ('workspace','tmp'):raise ValueError('Invalid output root')
            base=workspace if parts[0]=='workspace' else temp_root
            directory=base.joinpath(*parts[1:])
            if not directory.resolve().is_relative_to(base):raise ValueError('Output root escapes target')
            if directory.exists() and any(directory.iterdir()):raise ValueError('Existing build output must be empty')
        members=[m for m in bundle.getmembers() if m.name!='manifest.json']
        if len(members)!=len(manifest['files']) or {m.name for m in members}!=set(manifest['files']):raise ValueError('Build file inventory mismatch')
        for member in members:
            parts=Path(member.name).parts
            if not member.isfile() or len(parts)<2 or '..' in parts or parts[0] not in ('workspace','tmp'):raise ValueError('Invalid build member')
            base=workspace if parts[0]=='workspace' else temp_root
            target=base.joinpath(*parts[1:])
            if not target.resolve().is_relative_to(base):raise ValueError('Build path escapes output root')
            data=bundle.extractfile(member).read()
            if hashlib.sha256(data).hexdigest()!=manifest['files'][member.name]:raise ValueError('Build hash mismatch')
            target.parent.mkdir(parents=True,exist_ok=True);target.write_bytes(data);target.chmod(member.mode)
    print(f"Verified {len(members)} prepared files at {expected_sha}")

if __name__=='__main__':
    parser=argparse.ArgumentParser();parser.add_argument('mode',choices=['pack','unpack']);parser.add_argument('--workspace',default='.');parser.add_argument('--temp-root',default='/tmp');parser.add_argument('--archive',default='/tmp/v8-behavior-builds.tar');parser.add_argument('--expected-sha');args=parser.parse_args();transfer(**vars(args))
