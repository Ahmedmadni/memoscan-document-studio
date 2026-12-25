#!/usr/bin/env python3
"""One bounded CPU v2. Train/validation only; no final evaluator or app export."""
import argparse, importlib.util, json, math, os, platform, random, resource, statistics, time
from collections import Counter
from pathlib import Path

import numpy as np
from PIL import Image
import torch
from torch import nn
from torch.utils.data import DataLoader
from torch.nn import functional as F

def module(name, file):
    spec=importlib.util.spec_from_file_location(name,Path(__file__).with_name(file))
    m=importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)
    return m

v1=module("v1_train","arabic-amount-pilot-train.py")
data_code=module("v2_data","arabic-amount-pilot-v2-data.py")
ALPHABET=v1.ALPHABET
SEED=93264179
THREADS=4
BATCH=32
EPOCHS=12
MAX_SECONDS=600
WIDTH=320
HEIGHT=48
OVERFIT_STEPS=300
OVERFIT_SECONDS=90
CTC=nn.CTCLoss(blank=0,reduction="mean",zero_infinity=False)

def seed():
    torch.set_num_threads(THREADS)
    torch.set_num_interop_threads(1)
    torch.use_deterministic_algorithms(True)
    torch.manual_seed(SEED); np.random.seed(SEED); random.seed(SEED)

def preprocess(path):
    # Preserve image order and aspect ratio; no threshold-based ink trimming,
    # no target bounding boxes. Padding is background-relative with explicit
    # width (image geometry only), excluded from CTC.
    with Image.open(path) as img:
        im=img.convert("L")
        w,h=im.size
        scale=min(HEIGHT/h,WIDTH/w)
        nw,nh=max(1,round(w*scale)),max(1,round(h*scale))
        arr=np.asarray(im.resize((nw,nh),Image.Resampling.BILINEAR),dtype=np.float32)
        bg=float(np.percentile(arr,75))
        values=np.clip((bg-arr)/max(bg,1),-.2,1.)
        output=np.zeros((HEIGHT,WIDTH),np.float32)
        top=(HEIGHT-nh)//2
        output[top:top+nh,:nw]=values
    return torch.from_numpy(output).unsqueeze(0),nw

class Split:
    def __init__(self,path):
        assert path.name in ("train","val")
        self.rows=v1.load(path/"manifest.json")
        self.items=[]
        for row in self.rows:
            p=path/row["image"]
            assert v1.sha(p)==row["sha256"]
            label=row["expected"]
            assert label is None or (v1.AMOUNT.fullmatch(label) and not row["geometry_clipped"])
            target=torch.tensor([ALPHABET.index(c)+1 for c in label or ""],dtype=torch.long)
            image,w=preprocess(p)
            self.items.append((image,w,target,label is not None))
    def __len__(self): return len(self.items)
    def __getitem__(self,i): return self.items[i]

def collate(items):
    x,w,t,v=zip(*items)
    return torch.stack(x),torch.tensor(w),list(t),torch.tensor(v,dtype=torch.bool)

class Net(nn.Module):
    def __init__(self):
        super().__init__()
        layers=[]
        cin=1
        for c,s in [(24,(2,2)),(32,(2,1)),(48,(2,1)),(64,(2,1))]:
            layers.extend([nn.Conv2d(cin,c,3,stride=s,padding=1,bias=False),nn.BatchNorm2d(c),nn.ReLU()])
            cin=c
        self.cnn=nn.Sequential(*layers)
        # Do not average away height: punctuation/Arabic Indic glyphs differ
        # in vertical placement. Three height bins form the time features.
        self.project=nn.Sequential(nn.Conv1d(64*3,96,1),nn.ReLU())
        self.temporal=nn.ModuleList(v1.TemporalBlock(96,d) for d in (1,2,4))
        self.ctc=nn.Conv1d(96,len(ALPHABET)+1,1)
        self.reject=nn.Sequential(nn.Linear(192,48),nn.ReLU(),nn.Linear(48,1))
        # At initialization don't privilege blank (collapse can otherwise make
        # the gradients overwhelmingly blank). Blank remains fully learnable.
        with torch.no_grad(): self.ctc.bias[0]=-1.5
    def forward(self,x,w):
        h=self.cnn(x)
        b,c,height,t=h.shape
        assert height==3
        lengths=(w+1)//2
        mask=torch.arange(t)[None,:]<lengths[:,None]
        features=self.project(h.reshape(b,c*height,t))*mask[:,None,:]
        for block in self.temporal:
            features=block(features)*mask[:,None,:]
        mean=features.sum(-1)/lengths[:,None]
        mx=features.masked_fill(~mask[:,None,:],float("-inf")).amax(-1)
        return self.ctc(features).transpose(1,2),self.reject(torch.cat((mean,mx),1)).squeeze(1),lengths

def batch_loss(model, batch):
    x,w,targets,valid=batch
    logits,v,lengths=model(x,w)
    bce=F.binary_cross_entropy_with_logits(v,valid.float())
    ix=valid.nonzero().flatten().tolist()
    if ix:
        target_lengths=torch.tensor([len(targets[i]) for i in ix])
        min_alignment=torch.tensor([len(targets[i])+int((targets[i][1:]==targets[i][:-1]).sum()) for i in ix])
        assert bool((lengths[valid]>=min_alignment).all()),"CTC repeated-label alignment impossible"
        rc=CTC(logits[valid].log_softmax(-1).transpose(0,1),torch.cat([targets[i] for i in ix]),lengths[valid],target_lengths)
    else: rc=bce*0
    loss=rc+.4*bce
    assert torch.isfinite(loss)
    return loss,logits,v,lengths

def predict(model, ds, indices):
    # Inference gets only preprocessed images & image widths. Labels are read
    # afterward by score; do not supply labels, group, font or target strings.
    model.eval()
    results={}
    with torch.inference_mode():
        for j in range(0,len(indices),BATCH):
            group=indices[j:j+BATCH]
            x=torch.stack([ds.items[i][0] for i in group]); w=torch.tensor([ds.items[i][1] for i in group])
            logits,v,lengths=model(x,w)
            for i,z,r,l in zip(group,logits,v,lengths):
                z=z[:int(l)]
                pred=v1.decode(z,r)
                pred["blank_fraction"]=float((z.argmax(-1)==0).float().mean())
                results[ds.rows[i]["image"]]=pred
    return results

def metrics(model,ds,indices):
    preds=predict(model,ds,indices)
    rows=[ds.rows[i] for i in indices]
    g=v1.score(rows,preds,1.000001)["groups"]["all"]
    model.eval(); loss=[]
    with torch.no_grad():
        for j in range(0,len(indices),BATCH):
            loss.append(float(batch_loss(model,collate([ds.items[i] for i in indices[j:j+BATCH]]))[0]))
    return {"raw_exact":g["raw_exact"],"valid":g["valid"],"invalid":g["invalid"],
            "mean_loss":statistics.mean(loss),
            "blank_fraction":statistics.mean(p["blank_fraction"] for p in preds.values())}

def optimize(model,opt,batch):
    model.train()
    opt.zero_grad(set_to_none=True)
    loss,*_=batch_loss(model,batch)
    loss.backward(); nn.utils.clip_grad_norm_(model.parameters(),5); opt.step()
    return float(loss.detach())

def overfit(ds):
    # 24 unique synthetic training-only samples, deliberately across groups;
    # compare exact before/after on the *same* tiny sample, not generalization.
    ix=[]
    for group in data_code.VALID+data_code.INVALID:
        ix.extend([i for i,r in enumerate(ds.rows) if r["group"]==group and r["level"]<=1][:3])
    assert len(ix)==24
    model=Net()
    opt=torch.optim.AdamW(model.parameters(),lr=.003,weight_decay=.0001)
    batch=collate([ds.items[i] for i in ix])
    start=time.perf_counter(); log=[{"step":0,**metrics(model,ds,ix)}]
    steps=0
    for j in range(OVERFIT_STEPS):
        if time.perf_counter()-start>=OVERFIT_SECONDS: break
        optimize(model,opt,batch); steps+=1
        if steps%25==0:
            row={"step":steps,**metrics(model,ds,ix)}; log.append(row)
            print("OVERFIT",row,flush=True)
            if row["raw_exact"]==row["valid"]: break
    if log[-1]["step"]!=steps: log.append({"step":steps,**metrics(model,ds,ix)})
    preds=predict(model,ds,ix)
    rows=[ds.rows[i] for i in ix]
    valid_ok=sum(p["valid_probability"]>=.5 for r in rows if r["expected"] is not None for p in [preds[r["image"]]])
    invalid_ok=sum(p["valid_probability"]<.5 for r in rows if r["expected"] is None for p in [preds[r["image"]]])
    passed=log[-1]["raw_exact"]>=math.ceil(.90*log[-1]["valid"]) and valid_ok>=11 and invalid_ok>=11
    return {"passed":passed,"train_only":True,"samples":len(ix),"steps":steps,"seconds":time.perf_counter()-start,
            "curve":log,"valid_head_correct":valid_ok,"reject_head_correct":invalid_ok,
            "predictions":[{"expected":r["expected"],"group":r["group"],**preds[r["image"]]} for r in rows]}

def ctc_unit_test():
    literal="٢٢٬٢٣٤٫٥٠ 55.00"
    ids=[]
    for c in literal: ids.extend([ALPHABET.index(c)+1,ALPHABET.index(c)+1,0])
    probs=torch.full((len(ids),len(ALPHABET)+1),-20.)
    for i,v in enumerate(ids): probs[i,v]=20.
    assert v1.decode(probs,torch.tensor(20.))["text"]==literal
    assert len(ALPHABET)==len(set(ALPHABET))==25 and all(c in ALPHABET for c in "٠١٢٣٤٥٦٧٨٩0123456789٬٫., ")
    print("CTC_UNIT: repeats, exact Unicode, blank & literal space",flush=True)

def run(root,out,diagnostic_only=False):
    assert not out.exists(),"Do not repeat a pilot to improve results"
    out.mkdir(parents=True)
    seal=v1.load(root/"v2-seal.json")
    assert seal["no_holdout_access"] and seal["old_final_seal_metadata_only"]==data_code.OLD_SEAL["splits"]["holdout"]
    assert not (root/"data"/"holdout").exists()
    for s in ("train","val"):
        assert v1.sha(root/"data"/s/"manifest.json")==seal["splits"][s]["manifest_sha256"]
    seed(); ctc_unit_test()
    train=Split(root/"data/train")
    diag=overfit(train)
    v1.save(out/"diagnosis.json",diag)
    print("DIAGNOSTIC_GATE",diag["passed"],diag["curve"][-1],flush=True)
    if diagnostic_only or not diag["passed"]:
        return
    assert len(train)==8000
    val=Split(root/"data/val")
    assert len(val)==800
    # Independent new weights after overfit; no checkpoint selection.
    torch.manual_seed(SEED+1)
    model=Net()
    opt=torch.optim.AdamW(model.parameters(),lr=.0015,weight_decay=.0001)
    r=random.Random(SEED); train_monitor=r.sample(range(len(train)),320)
    val_indices=list(range(len(val)))
    log=[]; steps=0; completed=0; stopped=False
    started=time.perf_counter()
    for epoch in range(EPOCHS):
        dl=DataLoader(train,batch_size=BATCH,shuffle=True,generator=torch.Generator().manual_seed(SEED+epoch),collate_fn=collate)
        losses=[]
        for batch in dl:
            if time.perf_counter()-started>=MAX_SECONDS-25:
                # Reserve CPU wall-clock budget for the last fixed curve.
                stopped=True; break
            losses.append(optimize(model,opt,batch)); steps+=1
        if len(losses)==len(dl): completed+=1
        # Curves only; the final weights are fixed by the budget, no tuning.
        row={"epoch":epoch+1,"steps":len(losses),"train_batch_loss":statistics.mean(losses) if losses else None,
             "train_monitor":metrics(model,train,train_monitor),"validation":metrics(model,val,val_indices),
             "elapsed_seconds":time.perf_counter()-started}
        log.append(row);print("V2_CURVE",json.dumps(row),flush=True)
        if stopped or time.perf_counter()-started>=MAX_SECONDS-25: break
    elapsed=time.perf_counter()-started
    assert steps>0
    ckpt=out/"pilot-v2-research-only.pt"
    torch.save({"state_dict":model.state_dict(),"alphabet":ALPHABET,"blank":0,"architecture":"width-aware-v2","research_only":True},ckpt)
    preds=predict(model,val,val_indices)
    v1.save(out/"val-predictions.json",preds)
    grid=[v1.score(val.rows,preds,t) for t in v1.THRESHOLDS]
    safe=[r for r in grid if not r["groups"]["all"]["accepted_wrong"] and not r["groups"]["all"]["false_accept"]]
    best=max(safe,key=lambda r:(r["groups"]["all"]["accepted_correct"],-r["threshold"])) if safe else v1.score(val.rows,preds,1.000001)
    # No final holdout access or evaluation. Correct validation coverage alone
    # cannot release a model. Record raw wrong examples without repairing them.
    errors=[]
    for r in val.rows:
        p=preds[r["image"]]
        if r["expected"] is not None and p["text"]!=r["expected"]:
            errors.append({"image":r["image"],"group":r["group"],"expected":r["expected"],**p})
    v1.save(out/"raw-errors.json",errors)
    torch.set_num_threads(1); times=[]
    model.eval()
    with torch.inference_mode():
        for i in range(70):
            t=time.perf_counter()
            x,w=preprocess(root/"data/val"/val.rows[i]["image"])
            z,v,l=model(x[None],torch.tensor([w])); v1.decode(z[0,:int(l[0])],v[0])
            if i>=10: times.append((time.perf_counter()-t)*1e3)
    groups=best["groups"]
    promising=groups["all"]["coverage_correct"]>=.8 and all(groups[g]["coverage_correct"]>=.7 for g in data_code.VALID)
    report={"pilot_only":True,"eligible_for_app":False,"holdout_evaluated":False,
        "old_final_seal_metadata_only":seal["old_final_seal_metadata_only"],"diagnosis":diag,
        "train_samples":len(train),"val_samples":len(val),"seal":seal,
        "alphabet":ALPHABET,"blank":0,"reject_head":"binary validity",
        "budget":{"epochs_max":EPOCHS,"seconds_max":MAX_SECONDS,"threads":THREADS,"batch":BATCH},
        "completed_epochs":completed,"train_steps":steps,"elapsed_training_and_curves_seconds":elapsed,
        "curve":log,"parameters":sum(p.numel() for p in model.parameters()),
        "model_bytes":ckpt.stat().st_size,"model_sha256":v1.sha(ckpt),
        "environment":{"torch":torch.__version__,"python":platform.python_version(),"cpu_count":os.cpu_count(),
                       "platform":platform.platform(),"peak_rss_mib":resource.getrusage(resource.RUSAGE_SELF).ru_maxrss/1024},
        "cpu_inference":{"threads":1,"samples":len(times),"median_ms":statistics.median(times),"p95_ms":float(np.percentile(times,95))},
        "validation_grid":[{"threshold":x["threshold"],**x["groups"]["all"]} for x in grid],
        "locked_validation":best,"raw_error_count":len(errors),"common_wrong_outputs":Counter(e["text"] for e in errors).most_common(10),
        "final_gate":{"wrong":0,"false_accept":0,"coverage_overall":.8,"coverage_each_group":.7,"status":"NOT_EVALUATED"},
        "decision":"not eligible; validation only; await Muse" if promising else "REJECT: insufficient safe validation coverage"}
    v1.save(out/"report.json",report)
    for k in ("all",*data_code.VALID,*data_code.INVALID,"target:٢٤٫٧٥","target:١٬٢٣٤٫٥٠"):
        print("V2_GROUP",k,json.dumps(groups[k],ensure_ascii=False),flush=True)
    print("V2_RESULT",json.dumps({k:report[k] for k in ("decision","completed_epochs","train_steps","elapsed_training_and_curves_seconds","parameters","model_bytes","cpu_inference","environment","common_wrong_outputs")},ensure_ascii=False),flush=True)

if __name__=="__main__":
    p=argparse.ArgumentParser()
    p.add_argument("root",type=Path);p.add_argument("output",type=Path);p.add_argument("--diagnostic-only",action="store_true")
    a=p.parse_args();run(a.root,a.output,a.diagnostic_only)
