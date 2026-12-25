#!/usr/bin/env python3
"""Reproduce geometry fault solely from v1 train/val generator fixtures.
No sealed data files, no held-out manifest, no final archive access.
"""
import argparse, importlib.util, json, hashlib, random
from pathlib import Path
import numpy as np

def module(name,file):
    spec=importlib.util.spec_from_file_location(name,Path(__file__).with_name(file))
    m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m);return m
old=module("old_generator","arabic-amount-pilot-data.py")
new=module("new_generator","arabic-amount-pilot-v2-data.py")

def run(root):
    root.mkdir(parents=True,exist_ok=False)
    # Deliberately exclude any holdout fonts even from acquisition.
    old.SPEC["fonts"]={k:v for k,v in old.SPEC["fonts"].items() if k.startswith(("train-","val-"))}
    old.assets(root,True)
    rows=[]
    for split in ("train","val"):
        r=random.Random(old.SEEDS[split])
        dest=root/split;dest.mkdir()
        for font in sorted(k for k in old.SPEC["fonts"] if k.startswith(split+"-")):
            for group in old.VALID:
                # Separate diagnostic subset, not the frozen v1 validation metrics.
                for j in range(16):
                    pair_seed=r.getrandbits(64) if j%2==0 else pair_seed
                    label=old.token(random.Random(pair_seed),group,split,j)
                    layout=old.LAYOUTS[split][r.randrange(len(old.LAYOUTS[split]))]
                    name=hashlib.sha256(str(r.getrandbits(128)).encode()).hexdigest()[:24]+".png"
                    crop,clipped=new.render(dest/name,label,root/"fonts"/(font+".ttf"),layout,r,j%4,group,legacy=True)
                    rows.append({"split":split,"font":font,"group":group,"level":j%4,"image":name,
                                 "expected":label,"clipped":clipped,"crop":crop})
    result={}
    for split in ("train","val"):
        rr=[r for r in rows if r["split"]==split]
        result[split]={"samples":len(rr),"clipped":sum(bool(r["clipped"]) for r in rr),
                       "severity":{str(k):{"samples":sum(r["level"]==k for r in rr),
                                  "clipped":sum(r["level"]==k and bool(r["clipped"]) for r in rr)} for k in range(4)},
                       "examples":[r for r in rr if r["clipped"]][:8]}
    result["method"]="project conservative source glyph boxes through actual inverse camera transform; check full glyph inclusion in detector crop"
    result["scope"]="replayed positive generator fixtures only; not the original exact frozen manifest"
    result["holdout_access"]=False
    new.write_json(root/"audit.json",result)
    print("LEGACY_GEOMETRY_AUDIT",json.dumps(result,ensure_ascii=False),flush=True)
if __name__=="__main__":
    p=argparse.ArgumentParser();p.add_argument("root",type=Path);a=p.parse_args();run(a.root)
