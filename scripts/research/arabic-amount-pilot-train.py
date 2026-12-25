#!/usr/bin/env python3
"""CPU-only bounded pilot. The sealed final holdout is never read by this program.

Fixed architecture, seed, maximum epochs/seconds chosen before validation.
Inference receives only validation image pixels; scoring loads labels afterward.
No normalization, amount conversion, language/length hints, or corrections.
"""
import argparse
import hashlib
import json
import os
import platform
import random
import re
import resource
import statistics
import time
from pathlib import Path

import numpy as np
from PIL import Image
import torch
from torch import nn
from torch.utils.data import Dataset, DataLoader

ALPHABET = "٠١٢٣٤٥٦٧٨٩0123456789٬٫., "
BLANK = 0
D = "[0-9٠-٩]"
AMOUNT = re.compile(rf"(?:{D}{{1,7}}|{D}{{1,3}}(?:[,٬ ]{D}{{3}}){{1,2}})[.٫]{D}{{2}}\Z")
VALID = ("indic","western","mixed","space")
INVALID = ("malformed","reference","blank","occluded")
TARGETS = ("٢٤٫٧٥","١٬٢٣٤٫٥٠")
SEED = 257160944
THREADS = 4
BATCH = 48
EPOCHS = 6
MAX_SECONDS = 240
THRESHOLDS = [.50,.60,.70,.80,.85,.90,.95,.97,.98,.99,.995,.999,.9999]

def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()

def save(path,data):
    path.write_text(json.dumps(data,ensure_ascii=False,sort_keys=True,indent=2)+"\n",encoding="utf-8")

def load(path):
    return json.loads(path.read_text(encoding="utf-8"))

def preprocess(path):
    """Fixed detector crop, image-only rescaling, no tight text/label crop."""
    with Image.open(path) as image:
        gray=image.convert("L")
        width,height=gray.size
        scale=min(40/height,256/width)
        out=gray.resize((max(1,round(width*scale)),max(1,round(height*scale))),Image.Resampling.BILINEAR)
        pix=Image.new("L",(256,40),245)
        pix.paste(out,((256-out.width)//2,(40-out.height)//2))
        arr=1-np.asarray(pix,dtype=np.float32)/255
    return torch.from_numpy(arr.copy()).unsqueeze(0)

class TrainSet(Dataset):
    def __init__(self,directory):
        if directory.name!="train":
            raise ValueError("Training input must be the train split")
        self.rows=load(directory/"manifest.json")
        self.tensors=[]
        for row in self.rows:
            p=directory/row["image"]
            assert sha(p)==row["sha256"]
            expected=row["expected"]
            if expected is not None:
                assert AMOUNT.fullmatch(expected) and set(expected)<=set(ALPHABET)
            target=torch.tensor([ALPHABET.index(c)+1 for c in expected or ""],dtype=torch.long)
            self.tensors.append((preprocess(p),target,expected is not None))
    def __len__(self):
        return len(self.tensors)
    def __getitem__(self,index):
        return self.tensors[index]

def batch(items):
    images,targets,valid=zip(*items)
    return torch.stack(images),list(targets),torch.tensor(valid,dtype=torch.bool)

class TemporalBlock(nn.Module):
    def __init__(self,channels,dilation):
        super().__init__()
        self.layers=nn.Sequential(nn.Conv1d(channels,channels,3,padding=dilation,dilation=dilation,bias=False),
                                  nn.BatchNorm1d(channels),nn.ReLU())
    def forward(self,x):
        return x+self.layers(x)

class AmountNet(nn.Module):
    def __init__(self):
        super().__init__()
        layers=[]
        cin=1
        for c,stride in [(32,(2,2)),(64,(2,2)),(96,(2,1)),(128,(2,1))]:
            layers.extend([nn.Conv2d(cin,c,3,stride,padding=1,bias=False),nn.BatchNorm2d(c),nn.ReLU()])
            cin=c
        self.cnn=nn.Sequential(*layers)
        self.temporal=nn.Sequential(*(TemporalBlock(128,d) for d in (1,2,4,8)))
        self.ctc=nn.Conv1d(128,len(ALPHABET)+1,1)
        # Separate explicit reject/nonamount classifier. Nonamounts never
        # contribute guessed text targets to the sequence recognition loss.
        self.validity=nn.Sequential(nn.Linear(256,64),nn.ReLU(),nn.Linear(64,1))
    def forward(self,x):
        h=self.temporal(self.cnn(x).mean(dim=2))
        validity=self.validity(torch.cat((h.mean(dim=-1),h.amax(dim=-1)),dim=1)).squeeze(1)
        return self.ctc(h).transpose(1,2),validity

def decode(logits,validity):
    probs=logits.softmax(-1)
    peaks,ids=probs.max(-1)
    output=[]; scores=[]; previous=BLANK
    for i,p in zip(ids.tolist(),peaks.tolist()):
        if i!=BLANK:
            if i!=previous:
                output.append(ALPHABET[i-1]); scores.append(p)
            else:
                scores[-1]=max(scores[-1],p)
        previous=i
    # Exact raw unicode, no stripping, script conversion, grammar repair,
    # character substitution, expected length or candidate selection.
    raw="".join(output)
    minimum=min(scores) if scores else 0.0
    pvalid=float(validity.sigmoid().item())
    return {"text":raw,"min_character":minimum,"valid_probability":pvalid,
            "confidence":min(minimum,pvalid),"grammar_ok":bool(AMOUNT.fullmatch(raw))}

def infer_val(model,directory):
    # This routine has no manifest parameter, no expected text, category,
    # answer list, font name, or target hints; only opaque image names.
    if directory.name!="val":
        raise ValueError("Only validation inference is implemented")
    paths=sorted(directory.glob("*.png"))
    assert paths
    model.eval()
    results={}
    with torch.inference_mode():
        for i in range(0,len(paths),BATCH):
            group=paths[i:i+BATCH]
            logits,valid=model(torch.stack([preprocess(p) for p in group]))
            for path,z,v in zip(group,logits,valid):
                results[path.name]=decode(z,v)
    return results

def score(rows,pred,threshold):
    groups={}; errors=[]
    def update(group,expected,raw,accepted):
        g=groups.setdefault(group,{"valid":0,"invalid":0,"raw_exact":0,"accepted_correct":0,"accepted_wrong":0,"false_accept":0})
        g["valid" if expected is not None else "invalid"]+=1
        if expected is not None:
            g["raw_exact"]+=int(raw==expected)
            if accepted:
                g["accepted_correct" if raw==expected else "accepted_wrong"]+=1
        elif accepted:
            g["false_accept"]+=1
    for row in rows:
        expected=row["expected"]
        p=pred[row["image"]]
        accepted=p["grammar_ok"] and p["confidence"]>=threshold
        keys=["all",row["group"],"font:"+row["font"],"layout:"+str(row["layout"]),"level:"+str(row["level"])]
        if expected in TARGETS:
            keys.append("target:"+expected)
        for k in keys:
            update(k,expected,p["text"],accepted)
        if accepted and expected!=p["text"]:
            errors.append({"image":row["image"],"expected":expected,"group":row["group"],**p})
    for g in groups.values():
        g["coverage_correct"]=g["accepted_correct"]/g["valid"] if g["valid"] else None
        g["coverage_any"]= (g["accepted_correct"]+g["accepted_wrong"])/g["valid"] if g["valid"] else None
        g["false_accept_rate"]=g["false_accept"]/g["invalid"] if g["invalid"] else None
    return {"threshold":threshold,"groups":groups,"errors":errors}

def latency(model,directory):
    # Single thread, batch=1, actual validation image pixels; CPU proxy only.
    torch.set_num_threads(1)
    paths=sorted(directory.glob("*.png"))[:60]
    model.eval()
    times=[]
    with torch.inference_mode():
        for p in paths[:10]:
            x=preprocess(p).unsqueeze(0)
            model(x)
        for p in paths:
            t=time.perf_counter()
            x=preprocess(p).unsqueeze(0)
            logits,valid=model(x)
            decode(logits[0],valid[0])
            times.append((time.perf_counter()-t)*1000)
    return {"samples":len(times),"threads":1,"includes_preprocess_decode":True,
            "median_ms":statistics.median(times),"p95_ms":float(np.percentile(times,95))}

def run(data,output,seal_path):
    if output.exists():
        raise RuntimeError("Pilot output already exists; do not retrain for a better validation result")
    output.mkdir()
    seal=load(seal_path)
    assert seal["splits"]["holdout"]["sealed"] and not seal["splits"]["holdout"]["evaluated"]
    for s in ("train","val"):
        assert sha(data/s/"manifest.json")==seal["splits"][s]["manifest_sha256"]
    assert not (data/"holdout").exists()
    assert [x["char"] for x in seal["alphabet"]]==list(ALPHABET)
    torch.set_num_threads(THREADS)
    torch.set_num_interop_threads(1)
    torch.use_deterministic_algorithms(True)
    torch.manual_seed(SEED)
    random.seed(SEED)
    np.random.seed(SEED)
    dataset=TrainSet(data/"train")
    model=AmountNet()
    opt=torch.optim.AdamW(model.parameters(),lr=.0015,weight_decay=.0001)
    ctc=nn.CTCLoss(blank=BLANK,reduction="mean",zero_infinity=False)
    binary=nn.BCEWithLogitsLoss()
    train_log=[]
    steps=0
    started=time.perf_counter()
    completed=0
    stopped=False
    # Fixed budget, no validation during training, no hyperparameter/model
    # selection. A time cap stops training, not the acceptance criterion.
    for epoch in range(EPOCHS):
        dl=DataLoader(dataset,batch_size=BATCH,shuffle=True,
                      generator=torch.Generator().manual_seed(SEED+epoch),
                      collate_fn=batch,num_workers=0)
        losses=[]; epoch_steps=0
        model.train()
        for images,targets,valid in dl:
            if time.perf_counter()-started>=MAX_SECONDS:
                stopped=True
                break
            opt.zero_grad(set_to_none=True)
            logits,v=model(images)
            reject_loss=binary(v,valid.float())
            if valid.any():
                indices=valid.nonzero().flatten().tolist()
                lengths=torch.tensor([len(targets[i]) for i in indices],dtype=torch.long)
                packed=torch.cat([targets[i] for i in indices])
                assert int(lengths.max())*2 < logits.shape[1]
                recognition=ctc(logits[valid].log_softmax(-1).transpose(0,1),
                                packed,torch.full((len(indices),),logits.shape[1],dtype=torch.long),lengths)
            else:
                recognition=reject_loss*0
            loss=recognition+.4*reject_loss
            assert bool(torch.isfinite(loss))
            loss.backward()
            nn.utils.clip_grad_norm_(model.parameters(),5)
            opt.step()
            steps+=1; epoch_steps+=1
            losses.append(float(loss.detach()))
        if epoch_steps==len(dl):
            completed+=1
        row={"epoch":epoch+1,"steps":epoch_steps,"mean_train_loss":statistics.mean(losses) if losses else None,
             "elapsed_seconds":time.perf_counter()-started}
        train_log.append(row)
        print("TRAIN",row,flush=True)
        if stopped: break
    elapsed=time.perf_counter()-started
    assert steps>0
    checkpoint=output/"pilot-research-only.pt"
    torch.save({"state_dict":model.state_dict(),"alphabet":ALPHABET,"blank":BLANK,
                "reject":"separate binary validity head","architecture":"conv-temporal-ctc-v1"},checkpoint)
    del dataset
    # One validation-only run after training. Model is not altered afterward.
    predictions=infer_val(model,data/"val")
    save(output/"val-predictions.json",predictions)
    rows=load(data/"val"/"manifest.json")
    assert set(predictions)=={r["image"] for r in rows}
    assert all(sha(data/"val"/r["image"])==r["sha256"] for r in rows)
    grid=[score(rows,predictions,t) for t in THRESHOLDS]
    safe=[r for r in grid if r["groups"]["all"]["accepted_wrong"]==0 and r["groups"]["all"]["false_accept"]==0]
    # Maximize correct validation coverage subject to ZERO accepted errors.
    # If none exists, explicit reject-all; never claim reject-all is success.
    best=max(safe,key=lambda r:(r["groups"]["all"]["accepted_correct"],-r["threshold"])) if safe else score(rows,predictions,1.000001)
    all_group=best["groups"]["all"]
    report={"pilot_only":True,"holdout_evaluated":False,"holdout_seal":seal["splits"]["holdout"],
            "train_manifest_sha256":seal["splits"]["train"]["manifest_sha256"],
            "val_manifest_sha256":seal["splits"]["val"]["manifest_sha256"],
            "train_samples":seal["splits"]["train"]["samples"],"val_samples":len(rows),
            "alphabet":ALPHABET,"ctc_blank_index":0,"reject_head":"binary validity",
            "parameters":sum(p.numel() for p in model.parameters()),"model_sha256":sha(checkpoint),
            "model_bytes":checkpoint.stat().st_size,"seed":SEED,"budget":{"epochs_max":EPOCHS,"seconds_max":MAX_SECONDS,
            "batch":BATCH,"threads":THREADS},"completed_epochs":completed,"train_steps":steps,
            "training_seconds":elapsed,"time_cap_reached":stopped,"training_log":train_log,
            "environment":{"torch":torch.__version__,"python":platform.python_version(),"numpy":np.__version__,
                           "platform":platform.platform(),"cpu_count":os.cpu_count(),"cpu_threads":THREADS,
                           "peak_rss_mib":resource.getrusage(resource.RUSAGE_SELF).ru_maxrss/1024},
            "validation_grid":[{"threshold":g["threshold"],**g["groups"]["all"]} for g in grid],
            "locked_validation":best,"validation_only_policy":"max accepted correct with zero wrong/false; reject-all fallback",
            "final_gate":{"wrong":0,"false_accept":0,"coverage_overall":.8,"coverage_each_group":.7,"status":"NOT_EVALUATED"},
            "eligible_for_app":False,
            "recommendation":("reject this pilot candidate; no useful safe coverage" if not all_group["accepted_correct"]
                              else "validation only; no app integration or further training without Muse decision"),
            "cpu_inference":latency(model,data/"val")}
    save(output/"report.json",report)
    print("PILOT_RESULT",json.dumps({"raw_exact":all_group["raw_exact"],"valid":all_group["valid"],
          "accepted_correct":all_group["accepted_correct"],"wrong":all_group["accepted_wrong"],
          "false_accept":all_group["false_accept"],"threshold":best["threshold"],"training_seconds":elapsed,
          "epochs":completed,"steps":steps,"parameters":report["parameters"],
          "model_bytes":report["model_bytes"],"cpu_inference":report["cpu_inference"],
          "holdout_evaluated":False},ensure_ascii=False),flush=True)

if __name__=="__main__":
    ap=argparse.ArgumentParser()
    ap.add_argument("data",type=Path);ap.add_argument("output",type=Path);ap.add_argument("seal",type=Path)
    args=ap.parse_args()
    run(args.data,args.output,args.seal)
