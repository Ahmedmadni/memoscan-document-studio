#!/usr/bin/env python3
"""Research only: fixed-field synthetic receipt crops, no OCR app integration.

Acquire once, then freeze, infer-val, calibrate, infer-test, report. Prediction
never reads a manifest; only the scorer accesses labels. No amount conversion,
ground truth length, digit substitution, multiple candidates, or network at inference.
"""
import argparse, hashlib, io, json, math, random, re, urllib.parse, urllib.request
from pathlib import Path
import numpy as np
from PIL import Image, ImageDraw, ImageFont, ImageFilter, features
import onnxruntime as ort

MODEL_REV = 'e4832897906b6de6fdbe4245653031ddc70ede33'
FONT_REV = 'ba5b6e57f9ba58c967fbe54dafb5eaa12fcc77c9'
MODEL_FILES = {'waraqa-v1.onnx':'4b365feb518204c465543c94174d839234c07d3f00444d1ed9b7d963ee3b65d5'}
FONTS = {
    'val-almarai': ('almarai/Almarai-Regular.ttf','5b5cad33c8e5922083728d271cdcda91f96ba291f1307eccc4f4ef732dc19622'),
    'val-changa': ('changa/Changa[wght].ttf','7c4f7a14d4b70ac8816ea8df3a0b127aee4c5f5af7239aca2afecc84ddc7f4d3'),
    'val-lateef': ('lateef/Lateef-Regular.ttf','fcbd9e0227a4d7238880defa5fd74c012d69351150709e559a8577446145c2fc'),
    'test-scheherazade': ('scheherazadenew/ScheherazadeNew-Regular.ttf','794bac8dc9e83d1d620bc471ea694f5f31d0965ce8006490a79dfc51a2d283b3'),
    'test-mada': ('mada/Mada[wght].ttf','bf4d193ee78cea2fd8bdc9e64e5cb7e8a19ff76ab74f97a9a4a0e80f8f4cefde'),
    'test-markazi': ('markazitext/MarkaziText[wght].ttf','424b7331681160ff2a4b209bfc356ea9564d429a7daea43ee4dc28de8ff4f9fe'),
}
REQUIRED='٠١٢٣٤٥٦٧٨٩٬٫0123456789., '
# Exact printed Unicode. A syntax gate can reject malformed output; it cannot
# know whether a valid-looking number was read correctly or is an invoice ID.
D = '[0-9٠-٩]'
AMOUNT = re.compile(rf'(?:{D}{{1,7}}|{D}{{1,3}}(?:[,٬ ]{D}{{3}}){{1,2}})[.٫]{D}{{2}}\Z')
THRESHOLDS = [0.70,0.80,0.90,0.95,0.97,0.98,0.99,0.995,0.999,0.9999]
VALID = ('indic','western','mixed','space')
NEGATIVE = ('malformed','reference','blank','occluded')
TARGETS = ('٢٤٫٧٥','١٬٢٣٤٫٥٠')
INDIC = str.maketrans('0123456789.,','٠١٢٣٤٥٦٧٨٩٫٬')
def digest(p): return hashlib.sha256(p.read_bytes()).hexdigest()
def save_json(p,obj): p.write_text(json.dumps(obj,ensure_ascii=False,sort_keys=True,indent=2)+'\n',encoding='utf-8')
def load_json(p): return json.loads(p.read_text(encoding='utf-8'))
def get(p,url,expected,allow_download):
    if not p.exists():
        if not allow_download: raise RuntimeError(f'Missing local asset: {p}')
        p.parent.mkdir(parents=True,exist_ok=True)
        p.write_bytes(urllib.request.urlopen(url,timeout=120).read())
    assert digest(p)==expected,(p,digest(p))
def assets(root,download=False):
    for name,sha in MODEL_FILES.items():
        get(root/name,f'https://huggingface.co/ieasybooks-org/waraqa/resolve/{MODEL_REV}/models/v1.onnx',sha,download)
    for name,(file,sha) in FONTS.items():
        get(root/'fonts'/f'{name}.ttf',f'https://raw.githubusercontent.com/google/fonts/{FONT_REV}/ofl/{urllib.parse.quote(file)}',sha,download)

def token(r,kind,split,j):
    # Targets are not in validation. The two exact amounts are deliberate test cases.
    if kind=='indic' and split=='test' and j<2: return TARGETS[j]
    n=r.randint(10,987654) if j%2 else r.randint(10,999)
    frac=r.randint(0,99)
    western=f'{n:,}.{frac:02d}' if j%2 else f'{n}.{frac:02d}'
    if kind=='western': return western
    if kind=='indic': return western.translate(INDIC)
    if kind=='mixed':
        s=western.translate(INDIC)
        out=''.join(c.translate(str.maketrans('٠١٢٣٤٥٦٧٨٩','0123456789')) if i%2 and c in '٠١٢٣٤٥٦٧٨٩' else c for i,c in enumerate(s))
        return out
    if kind=='space': return f'{max(1000,n):,}.{frac:02d}'.replace(',',' ').translate(INDIC if j%2 else {})
    if kind=='malformed': return r.choice(['٣٧٫٤B','9,27.80','57..19','٩٦٥٫٢','٣٧٫٤٢X','37.4O','8,901L42','٣٬٨٤٫٢١'])
    if kind=='reference': return r.choice(['TX-87.32','SKU 4589','2027/01/08','USD 63.18','VAT ٨٢٫٦١','RF-٧٣٫٢٥','رقم ٥٢٫٧١','خصم ١٦٫٨٩'])
    if kind=='blank': return r.choice(['','–','••','____','لا يوجد'])
    return western.translate(INDIC) if j%2 else western

def draw_crop(path,txt,fontfile,r,level,occluded):
    # Fixed right-side amount cell, not a token-length-based or oracle crop.
    # Simulate printed receipt on paper, typed labels/borders, uneven light,
    # perspective, focus, motion-like blur, sensor noise and JPEG compression.
    width,height=640,280
    paper=Image.new('RGB',(width,height),(r.randint(235,255),)*3)
    dr=ImageDraw.Draw(paper)
    small=ImageFont.truetype(str(fontfile),23)
    f=ImageFont.truetype(str(fontfile),r.choice([33,38,42,45,50]))
    ink=(r.randint(0,37),)*3
    dr.text((30,20),'MOCK     /     فاتورة اختبار',font=small,fill=ink)
    dr.line((20,66,620,66),fill=(155,)*3,width=1)
    dr.text((30,125),'TOTAL',font=small,fill=ink,anchor='lm')
    dr.line((200,78,200,192),fill=(190,)*3,width=1)
    x=r.randint(224,254); y=132+r.randint(-7,7)
    dr.text((x,y),txt,font=f,fill=ink,anchor='lm',direction='ltr')
    if occluded:
        # Deliberate untrustworthy fields: irregular white obstruction through printed glyphs,
        # not a labelled alternative amount. Extent is independent of actual string length.
        xx=r.randint(x+12,x+34)
        dr.rectangle((xx,98,xx+r.randint(36,63),156),fill=(247,)*3)
    dr.line((20,198,620,198),fill=(155,)*3,width=1)
    dr.text((30,218),'SYNTHETIC BILL / NO REAL TRANSACTION',font=small,fill=ink)
    jitter=[0.000,0.0005,0.001,0.0016][level]
    # mild projective distortion, subpixel shifts; out-of-frame remains paper
    coefficients=(1+r.uniform(-jitter*15,jitter*15),r.uniform(-jitter*12,jitter*12),r.uniform(-4,4)*level,
                  r.uniform(-jitter*12,jitter*12),1+r.uniform(-jitter*15,jitter*15),r.uniform(-3,3)*level,
                  r.uniform(-jitter,jitter)/4,r.uniform(-jitter,jitter)/4)
    paper=paper.transform(paper.size,Image.Transform.PERSPECTIVE,coefficients,Image.Resampling.BICUBIC,fillcolor=(242,)*3)
    a=np.asarray(paper,dtype=np.float32)
    yy,xx=np.mgrid[:height,:width]
    lighting=1-(level*.023)*((xx-width*.25)/width)-level*.025*np.exp(-((xx-r.uniform(150,500))**2)/(2*85**2))
    rng=np.random.default_rng(r.randrange(2**32))
    a=a*lighting[:,:,None]+rng.normal(0,[0.5,2.0,4.0,7.0][level],a.shape)
    paper=Image.fromarray(np.clip(a,0,255).astype('uint8'))
    if level: paper=paper.filter(ImageFilter.GaussianBlur([0,.5,.95,1.45][level]))
    if level>=2:
        down=[1,1,.82,.66][level]
        paper=paper.resize((round(width*down),round(height*down)),Image.Resampling.BILINEAR).resize((width,height),Image.Resampling.BICUBIC)
    buf=io.BytesIO();paper.save(buf,'JPEG',quality=[97,86,70,48][level],subsampling=0)
    # Same fixed coordinates for every sample, independent of labels and class.
    img=Image.open(io.BytesIO(buf.getvalue())).crop((213,78,624,191))
    img.save(path,'PNG',compress_level=6)

def freeze(root):
    assets(root);assert features.check('raqm'); preflight(root)
    assert load_json(root/'charset-preflight.json')['complete']
    output=root/'corpus'; output.mkdir(exist_ok=True)
    for split,seed,reps in [('val',468291327,5),('test',732095841,10)]:
        directory=output/split;directory.mkdir(exist_ok=True)
        r=random.Random(seed); rows=[]
        for font in [f for f in FONTS if f.startswith(split+'-')]:
            for level in range(4):
                for kind in VALID+NEGATIVE:
                    for j in range(reps):
                        text=token(r,kind,split,j)
                        # manifest labels never conveyed to recognition.
                        name=hashlib.sha256(str(r.getrandbits(128)).encode()).hexdigest()[:24]+'.png'
                        draw_crop(directory/name,text,root/'fonts'/f'{font}.ttf',r,level,kind=='occluded')
                        label=text if kind in VALID else None
                        if label is not None: assert AMOUNT.fullmatch(label),(kind,label)
                        rows.append(dict(image=name,sha256=digest(directory/name),printed=text,expected=label,category=kind,font=font,level=level))
        rows.sort(key=lambda x:x['image'])
        p=output/(split+'-manifest.json');save_json(p,rows)
        print('FROZEN',split,len(rows),digest(p),flush=True)
    assert not set(x['sha256'] for x in load_json(output/'val-manifest.json'))&set(x['sha256'] for x in load_json(output/'test-manifest.json'))

def session(root):
    options=ort.SessionOptions()
    options.intra_op_num_threads=2;options.inter_op_num_threads=1;options.log_severity_level=3
    return ort.InferenceSession(str(root/'waraqa-v1.onnx'),sess_options=options,providers=['CPUExecutionProvider'])
def preflight(root):
    assets(root)
    model=session(root)
    meta=model.get_modelmeta().custom_metadata_map
    alphabet=json.loads(meta['alphabet'])
    classes=model.get_outputs()[0].shape[-1]
    evidence=dict(model_revision=MODEL_REV,model_sha256=digest(root/'waraqa-v1.onnx'),
                  alphabet_entries=len(alphabet),output_classes=classes,
                  required=[dict(character=c,codepoint=f'U+{ord(c):04X}',ctc_index=alphabet.index(c)+1 if c in alphabet else None) for c in REQUIRED],
                  missing=[c for c in REQUIRED if c not in alphabet])
    from fontTools.ttLib import TTFont
    evidence['font_missing']={f:[c for c in REQUIRED if ord(c) not in TTFont(root/'fonts'/f'{f}.ttf').getBestCmap()] for f in FONTS}
    evidence['complete']=not evidence['missing'] and len(alphabet)+1==classes and not any(evidence['font_missing'].values())
    save_json(root/'charset-preflight.json',evidence)
    assert evidence['complete'],evidence
    print('CHARSET_PREFLIGHT',json.dumps(evidence,ensure_ascii=False),flush=True)
def preprocess(p):
    # Fixed image-only contrast/ink bounds (no expected label, amount length,
    # script, or category). Preserve all visible ink in the field, including
    # letters and malformed punctuation. Blank result stays a blank input.
    image=Image.open(p).convert('L')
    a=np.asarray(image)
    dark=np.percentile(a,2); light=np.percentile(a,95)
    mask=a<min(190, light-45)
    if mask.any():
        ys,xs=np.where(mask); pad=4
        image=image.crop((max(0,int(xs.min())-pad),max(0,int(ys.min())-pad),
                          min(image.width,int(xs.max())+pad+1),min(image.height,int(ys.max())+pad+1)))
    a=np.asarray(image,dtype=np.float32)
    if light-dark>=40:
        a=np.clip((a-dark)*255/(light-dark),0,255)
    image=Image.fromarray(a.astype('uint8'))
    w,h=image.size; tw=min(2048,max(8,round(w*64/h)))
    arr=1-np.asarray(image.resize((tw,64),Image.Resampling.BICUBIC if h<64 else Image.Resampling.BOX),dtype=np.float32)/255
    return arr

def infer(root,split):
    # Read local image bytes, no manifest or label/length. Exact raw visual-order
    # CTC is appropriate for the left-to-right numeric token field.
    assets(root); assert load_json(root/'charset-preflight.json')['complete']
    model=session(root); alphabet=['<blank>']+json.loads(model.get_modelmeta().custom_metadata_map['alphabet'])
    result={}
    paths=sorted((root/'corpus'/split).glob('*.png'))
    for offset in range(0,len(paths),8):
        batch=paths[offset:offset+8]; images=[preprocess(p) for p in batch]
        widths=np.array([a.shape[1] for a in images],dtype=np.int64)
        w=math.ceil((int(widths.max())+16)/4)*4
        data=np.zeros((len(images),1,64,w),dtype=np.float32)
        for n,a in enumerate(images): data[n,0,:,:a.shape[1]]=a
        logits,lengths=model.run(None,{'image':data,'widths':widths})
        for p,logprobs,length in zip(batch,logits,lengths):
            probs=np.exp(logprobs[:int(length)])
            assert np.max(np.abs(probs.sum(axis=-1)-1))<1e-3
            ix=probs.argmax(axis=1);conf=probs.max(axis=1)
            chars=[];peaks=[];prev=0
            for k,v in zip(ix,conf):
                if k and k!=prev: chars.append(alphabet[k]);peaks.append(float(v))
                elif k: peaks[-1]=max(peaks[-1],float(v))
                prev=k
            # Never strip, normalize, substitute, reorder or extract a substring.
            text=''.join(chars)
            result[p.name]={'text':text,'min':float(min(peaks)) if peaks else 0,'mean':float(np.mean(peaks)) if peaks else 0}
    save_json(root/(split+'-predictions.json'),result)
    print('INFERRED',split,len(result),flush=True)
def score(root,split,threshold):
    manifest=load_json(root/'corpus'/(split+'-manifest.json'))
    pred=load_json(root/(split+'-predictions.json'))
    assert set(pred)=={row['image'] for row in manifest}
    groups={}; errors=[]
    def update(key,expected,raw,accepted):
        g=groups.setdefault(key,dict(valid=0,invalid=0,raw_exact=0,accepted_correct=0,accepted_wrong=0,false_accept=0))
        g['valid' if expected is not None else 'invalid']+=1
        if expected is not None:
            g['raw_exact']+=int(raw==expected)
            if accepted:g['accepted_correct' if raw==expected else 'accepted_wrong']+=1
        elif accepted:g['false_accept']+=1
    for row in manifest:
        expected=row['expected']; p=pred[row['image']]; raw=p['text']
        accepted=bool(AMOUNT.fullmatch(raw) and p['min']>=threshold)
        for key in ['all',row['category'],'font:'+row['font'],'level:'+str(row['level'])]+(['target:'+expected] if expected in TARGETS else []):
            update(key,expected,raw,accepted)
        if accepted and expected!=raw: errors.append({**row,**p})
    return dict(threshold=threshold,groups=groups,errors=errors)
def calibrate(root):
    rows=[score(root,'val',t) for t in THRESHOLDS]
    safe=[r for r in rows if r['groups']['all']['accepted_wrong']==r['groups']['all']['false_accept']==0]
    # highest coverage among safe operating points; no final-test tuning.
    best=max(safe,key=lambda r:(r['groups']['all']['accepted_correct'],-r['threshold'])) if safe else None
    # If no valid safe operating point exists, test 0.9999 as fixed diagnostic only.
    locked=dict(threshold=best['threshold'] if best else THRESHOLDS[-1],validation_safe=bool(best),
                validation=[dict(threshold=r['threshold'],**r['groups']['all']) for r in rows])
    save_json(root/'locked-policy.json',locked);print('LOCKED',json.dumps(locked),flush=True)
def report(root):
    locked=load_json(root/'locked-policy.json'); result=score(root,'test',locked['threshold'])
    a=result['groups']['all']; per=result['groups']
    # A reject-all policy is not a useful recognizer. Minimum coverage was
    # specified before opening the final test (80% overall, 70% each script).
    eligible=(locked['validation_safe'] and not a['accepted_wrong'] and not a['false_accept']
              and a['accepted_correct']/a['valid']>=.8 and all(per[i]['accepted_correct']/per[i]['valid']>=.7 for i in VALID))
    report=dict(model_revision=MODEL_REV,font_revision=FONT_REV,model_files=MODEL_FILES,charset_preflight=load_json(root/'charset-preflight.json'),
        manifests={s:digest(root/'corpus'/(s+'-manifest.json')) for s in ['val','test']},policy=locked,
        final_test=result,eligible_for_further_device_validation=eligible,
        environment=dict(pillow=Image.__version__,numpy=np.__version__,onnxruntime=ort.__version__,raqm=features.version('raqm'),freetype=features.version('freetype2'),jpeg=features.version('libjpeg_turbo')))
    save_json(root/'report.json',report);print(json.dumps({**report,'final_test':{**result,'errors':result['errors'][:6]}},ensure_ascii=False,indent=2))
def main():
    p=argparse.ArgumentParser();p.add_argument('stage',choices=['acquire','preflight','freeze','infer-val','calibrate','infer-test','report']);p.add_argument('root',type=Path);args=p.parse_args();root=args.root
    if args.stage=='acquire': assets(root,True)
    elif args.stage=='preflight': preflight(root)
    elif args.stage=='freeze': freeze(root)
    elif args.stage=='infer-val': infer(root,'val')
    elif args.stage=='calibrate': calibrate(root)
    elif args.stage=='infer-test':
        assert (root/'locked-policy.json').is_file(),'Calibrate validation before opening final test'
        infer(root,'test')
    elif args.stage=='report': report(root)
if __name__=='__main__':main()
