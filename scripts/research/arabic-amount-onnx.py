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
import yaml
import onnxruntime as ort

MODEL_REV = '14aaedcd75825982689ecf5cd64ab33ee083215a'
FONT_REV = 'ba5b6e57f9ba58c967fbe54dafb5eaa12fcc77c9'
MODEL_FILES = {
    'inference.yml': '21368419e6c016c31db55d316d59e11c128e1913e6e6fe10287084710043d3a6',
    'inference.onnx': '799113ebf267fbe742deb99eb36e8d42c9ddc5291ceacf92add41b4d52a59110',
}
FONTS = {
    'val-naskh': ('notonaskharabic/NotoNaskhArabic[wght].ttf','67b5a525a661b607971fbd3f96a81b89d3a768e74534fca84f18ac97e6fab72f'),
    'val-sans': ('notosansarabic/NotoSansArabic[wdth,wght].ttf','63111b5b2e074dd48cc67692e0a2726d86ee94c1c37fe8598257b7b4e87e869e'),
    'val-kufi': ('notokufiarabic/NotoKufiArabic[wght].ttf','494f6b61469d7a02a2d63f0fc4930bb007388d8cfe551de5eb98354e100889f3'),
    'test-amiri': ('amiri/Amiri-Regular.ttf','ab391c4147d054c48976e98322ad0eefe1427aa0e0502a12a4c75d80a70cfcd7'),
    'test-cairo': ('cairo/Cairo[slnt,wght].ttf','667c987182391c91f4e57a2f455b1794fb5e3ee6ca4ef3383e86bb690fa9c964'),
    'test-tajawal': ('tajawal/Tajawal-Regular.ttf','6882892da3e03527d5db2bbab3b48bde6ef2e878a43f522d1a4eebda90010a19'),
}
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
        get(root/name,f'https://huggingface.co/PaddlePaddle/arabic_PP-OCRv5_mobile_rec_onnx/resolve/{MODEL_REV}/{name}',sha,download)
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
    if kind=='malformed': return r.choice(['٢٤٫٧S','1,23.50','24..75','١٢٣٫٥','٢٤٫٧٥X','12.3O','1,234L50','١٬٢٤٫٥٠'])
    if kind=='reference': return r.choice(['INV-24.75','REF 1234','2026/12/24','SAR 24.75','VAT ١٢٫٥٠','AB-٢٤٫٧٥','رقم ٢٤٫٧٥','خصم ١٢٫٥٠'])
    if kind=='blank': return r.choice(['','—','•','...','غير متاح'])
    return western.translate(INDIC) if j%2 else western

def draw_crop(path,txt,fontfile,r,level,occluded):
    # Fixed right-side amount cell, not a token-length-based or oracle crop.
    # Simulate printed receipt on paper, typed labels/borders, uneven light,
    # perspective, focus, motion-like blur, sensor noise and JPEG compression.
    width,height=600,260
    paper=Image.new('RGB',(width,height),(r.randint(235,255),)*3)
    dr=ImageDraw.Draw(paper)
    small=ImageFont.truetype(str(fontfile),23)
    f=ImageFont.truetype(str(fontfile),r.choice([34,37,40,43,46]))
    ink=(r.randint(0,37),)*3
    dr.text((30,20),'SAMPLE   /   إيصال تجريبي',font=small,fill=ink)
    dr.line((20,66,580,66),fill=(155,)*3,width=1)
    dr.text((30,113),'TOTAL',font=small,fill=ink,anchor='lm')
    dr.line((200,78,200,172),fill=(190,)*3,width=1)
    x=r.randint(226,248); y=127+r.randint(-5,5)
    dr.text((x,y),txt,font=f,fill=ink,anchor='lm',direction='ltr')
    if occluded:
        # Deliberate untrustworthy fields: irregular white obstruction through printed glyphs,
        # not a labelled alternative amount. Extent is independent of actual string length.
        xx=r.randint(x+12,x+34)
        dr.rectangle((xx,98,xx+r.randint(36,63),156),fill=(247,)*3)
    dr.line((20,181,580,181),fill=(155,)*3,width=1)
    dr.text((30,199),'DUMMY RECEIPT / NO REAL TRANSACTION',font=small,fill=ink)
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
    img=Image.open(io.BytesIO(buf.getvalue())).crop((216,83,584,174))
    img.save(path,'PNG',compress_level=6)

def freeze(root):
    assets(root);assert features.check('raqm')
    output=root/'corpus'; output.mkdir(exist_ok=True)
    for split,seed,reps in [('val',28469301,5),('test',90786341,10)]:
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

def preprocess(p):
    image=Image.open(p).convert('RGB')
    w,h=image.size; tw=min(320,math.ceil(48*w/h))
    data=np.asarray(image.resize((tw,48),Image.Resampling.BILINEAR),dtype=np.float32)[:,:,::-1]
    data=(data/255.0-.5)/.5
    padded=np.zeros((3,48,320),np.float32)
    padded[:,:,:tw]=data.transpose(2,0,1)
    return padded

def infer(root,split):
    # Reads images from the named split only. Never reads expected text or label lengths.
    assets(root); options=ort.SessionOptions();options.intra_op_num_threads=2;options.inter_op_num_threads=1;options.log_severity_level=3
    s=ort.InferenceSession(str(root/'inference.onnx'),sess_options=options,providers=['CPUExecutionProvider'])
    alphabet=['<blank>']+yaml.safe_load((root/'inference.yml').read_text())['PostProcess']['character_dict']+[' ']
    assert len(alphabet)==s.get_outputs()[0].shape[-1]
    result={}
    paths=sorted((root/'corpus'/split).glob('*.png'))
    for offset in range(0,len(paths),16):
        batch=paths[offset:offset+16]
        output=s.run(None,{'x':np.stack([preprocess(p) for p in batch])})[0]
        # CTC model already returns probabilities.
        assert output.min()>=-1e-6 and np.max(np.abs(output.sum(axis=-1)-1))<1e-3
        for p,probs in zip(batch,output):
            indices=probs.argmax(axis=1); selected=(indices!=0)&np.r_[True,indices[1:]!=indices[:-1]]
            vals=probs.max(axis=1)[selected]
            # Numeric field is visually LTR. Do not reverse, normalize, strip,
            # repair, or otherwise transform the decoded Unicode characters.
            text=''.join(alphabet[i] for i in indices[selected])
            result[p.name]={'text':text,'min':float(vals.min()) if len(vals) else 0,'mean':float(vals.mean()) if len(vals) else 0}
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
    report=dict(model_revision=MODEL_REV,font_revision=FONT_REV,model_files=MODEL_FILES,
        manifests={s:digest(root/'corpus'/(s+'-manifest.json')) for s in ['val','test']},policy=locked,
        final_test=result,eligible_for_further_device_validation=eligible,
        environment=dict(pillow=Image.__version__,numpy=np.__version__,onnxruntime=ort.__version__,raqm=features.version('raqm'),freetype=features.version('freetype2'),jpeg=features.version('libjpeg_turbo')))
    save_json(root/'report.json',report);print(json.dumps({**report,'final_test':{**result,'errors':result['errors'][:6]}},ensure_ascii=False,indent=2))
def main():
    p=argparse.ArgumentParser();p.add_argument('stage',choices=['acquire','freeze','infer-val','calibrate','infer-test','report']);p.add_argument('root',type=Path);args=p.parse_args();root=args.root
    if args.stage=='acquire': assets(root,True)
    elif args.stage=='freeze': freeze(root)
    elif args.stage=='infer-val': infer(root,'val')
    elif args.stage=='calibrate': calibrate(root)
    elif args.stage=='infer-test':
        assert (root/'locked-policy.json').is_file(),'Calibrate validation before opening final test'
        infer(root,'test')
    elif args.stage=='report': report(root)
if __name__=='__main__':main()
