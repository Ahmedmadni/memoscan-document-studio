import argparse,importlib.util,sys,json,random,time,statistics
from pathlib import Path
p=Path(__file__).with_name("arabic-amount-pilot-v2-train.py")
spec=importlib.util.spec_from_file_location("v2",p);m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
import torch
from torch import nn
torch.set_num_threads(4);torch.set_num_interop_threads(1);torch.manual_seed(m.SEED)
v1=m.v1; d=m.data_code
a=argparse.ArgumentParser();a.add_argument("root",type=Path);a.add_argument("output",type=Path);args=a.parse_args()
train=args.root/"data/train"; assert len(v1.load(train/"manifest.json"))==256
ds=v1.TrainSet(train)
idx=[]
for group in d.VALID+d.INVALID:
    idx.extend([i for i,r in enumerate(ds.rows) if r["group"]==group and r["level"]<=1][:3])
rows=[ds.rows[i] for i in idx]
x,labels,valid=v1.batch([ds[i] for i in idx])
model=v1.AmountNet()
opt=torch.optim.AdamW(model.parameters(),lr=.003,weight_decay=.0001)
ctc=nn.CTCLoss(blank=0,reduction="mean",zero_infinity=False)
bce=nn.BCEWithLogitsLoss()
start=time.perf_counter();curve=[]
def lossfn(z,r):
 ix=valid.nonzero().flatten().tolist(); lengths=torch.tensor([len(labels[i]) for i in ix])
 return ctc(z[valid].log_softmax(-1).transpose(0,1),torch.cat([labels[i] for i in ix]),torch.full((len(ix),),z.shape[1],dtype=torch.long),lengths)+.4*bce(r,valid.float())
def score(s):
 model.eval()
 with torch.no_grad():
  z,r=model(x);p=[v1.decode(a,b) for a,b in zip(z,r)]
  row={"step":s,"raw_exact":sum(a["text"]==b["expected"] for a,b in zip(p,rows) if b["expected"] is not None),"valid":12,"invalid":12,"loss":float(lossfn(z,r)),"blank_fraction":float((z.argmax(-1)==0).float().mean()),"valid_head_correct":sum(a["valid_probability"]>=.5 for a,b in zip(p,rows) if b["expected"] is not None),"reject_head_correct":sum(a["valid_probability"]<.5 for a,b in zip(p,rows) if b["expected"] is None)}
  curve.append(row);print(row,flush=True)
score(0)
steps=0
for j in range(75):
 if time.perf_counter()-start>=90: break
 model.train();opt.zero_grad();z,r=model(x);loss=lossfn(z,r);loss.backward();nn.utils.clip_grad_norm_(model.parameters(),5);opt.step()
 steps+=1
 if steps%25==0:score(steps)
if curve[-1]["step"]!=steps:score(steps)
v1.save(args.output,{"scope":"same 24 v2 diagnostic train-only samples (not v1 frozen validation), diagnostic only","steps":steps,"seconds":time.perf_counter()-start,"curve":curve})
