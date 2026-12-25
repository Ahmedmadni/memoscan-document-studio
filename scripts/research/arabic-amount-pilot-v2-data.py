#!/usr/bin/env python3
"""V2 original synthetic data only; never generate, read, download or unpack final holdout."""
import argparse
import hashlib
import io
import json
import random
import re
import urllib.parse
import urllib.request
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont, features
from fontTools.ttLib import TTFont

ALPHABET = "٠١٢٣٤٥٦٧٨٩0123456789٬٫., "
D = "[0-9٠-٩]"
AMOUNT = re.compile(rf"(?:{D}{{1,7}}|{D}{{1,3}}(?:[,٬ ]{D}{{3}}){{1,2}})[.٫]{D}{{2}}\Z")
TARGETS = ("٢٤٫٧٥", "١٬٢٣٤٫٥٠")
VALID = ("indic", "western", "mixed", "space")
INVALID = ("malformed", "reference", "blank", "occluded")
TO_INDIC = str.maketrans("0123456789.,", "٠١٢٣٤٥٦٧٨٩٫٬")
SPEC = json.loads(Path(__file__).with_name("amount-pilot-v2-fonts.json").read_text())
SEEDS = {"train": 529610311, "val": 837294103}
LAYOUTS = {
    "train": [(526,190,128,40,352,82,10),(548,200,52,71,400,80,11),
              (518,188,153,49,335,79,12),(548,194,88,63,390,83,13)],
    "val": [(563,215,155,88,375,81,14),(509,191,39,38,409,86,15),
            (572,194,176,59,358,77,16),(543,204,78,53,410,92,17)],
}
COUNTS = {"train": (350,150), "val": (25,25)}
# Existing #34 seal metadata only; do not touch the sealed archive.
OLD_SEAL = json.loads((Path(__file__).parents[2]/"docs/ARABIC-AMOUNT-PILOT-FREEZE-20261225.json").read_text())
def sha(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()

def write_json(path, data):
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2, sort_keys=True) + "\n", encoding="utf-8")

def fetch(path, url, expected, download):
    if not path.exists():
        if not download:
            raise RuntimeError(f"Missing pinned local source: {path.name}")
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(urllib.request.urlopen(url, timeout=90).read())
    if sha(path) != expected:
        raise RuntimeError(f"Asset SHA mismatch: {path.name}")

def assets(root, download=False):
    if not features.check("raqm"):
        raise RuntimeError("Pillow RAQM unavailable")
    evidence = {}
    for key, (font_path, font_hash, license_hash) in SPEC["fonts"].items():
        base = "https://raw.githubusercontent.com/google/fonts/" + SPEC["revision"] + "/ofl/"
        face = root / "fonts" / (key + ".ttf")
        lic = root / "fonts" / (key + ".OFL.txt")
        fetch(face, base + urllib.parse.quote(font_path), font_hash, download)
        fetch(lic, base + font_path.split("/")[0] + "/OFL.txt", license_hash, download)
        text = lic.read_text(encoding="utf-8")
        assert "SIL OPEN FONT LICENSE" in text.upper() and "1.1" in text, key
        cmap = TTFont(face).getBestCmap()
        missing = [f"U+{ord(c):04X}" for c in ALPHABET if ord(c) not in cmap]
        assert not missing, (key, missing)
        evidence[key] = {"source": base + urllib.parse.quote(font_path),
                         "license_source": base + font_path.split("/")[0] + "/OFL.txt",
                         "font_sha256": font_hash, "license_sha256": license_hash,
                         "license": "OFL-1.1", "missing": missing}
    return evidence

def token(r, kind, split, j):
    # Adjacent pairs share all digits except one easily confused final glyph.
    # Pair RNG is separate from the image RNG; no token/length passed to inference.
    pair = j // 2
    n = r.randint(1000, 987654) if pair % 2 else r.randint(1, 999)
    frac = r.randrange(100)
    alternatives = ((0, 5), (1, 7), (2, 3), (6, 9), (4, 8))
    a, b = alternatives[pair % len(alternatives)]
    frac = (frac // 10) * 10 + (a if j % 2 == 0 else b)
    western = f"{n:,}.{frac:02d}" if pair % 2 else f"{n}.{frac:02d}"
    if kind == "indic":
        if split != "train" and j < 10:
            return TARGETS[j % 2]
        out = western.translate(TO_INDIC)
    elif kind == "western":
        out = western
    elif kind == "mixed":
        out = "".join(c.translate(TO_INDIC) if i % 2 == pair % 2 else c for i, c in enumerate(western))
    elif kind == "space":
        out = f"{max(1000,n):,}.{frac:02d}".replace(",", " ")
        if pair % 2:
            out = out.translate(TO_INDIC)
    elif kind == "malformed":
        out = r.choice([western.replace(".", ".."), western[:-1], western + "X",
                        f"{n},2.{frac:02d}", f"{n}.O{frac%10}",
                        western.translate(TO_INDIC).replace("٫", "٬٫")])
    elif kind == "reference":
        out = r.choice(["REF " + western, "INV-" + western.translate(TO_INDIC),
                        "رقم " + western.translate(TO_INDIC), "2027/01/" + f"{pair%28+1:02d}",
                        "TX-" + str(n), "VAT " + western])
    elif kind == "blank":
        out = r.choice(["", "", "", "—", "••", "____", "لا يوجد"])
    else:
        out = western.translate(TO_INDIC) if pair % 2 else western
    # Prevent the two diagnostic strings from ever being direct training targets.
    if split == "train" and out in TARGETS:
        out = out[:-1] + "٩"
    return out

def draw_numeric(draw, xy, label, font, color):
    """Print an isolated left-to-right numeric field, exact code-point order.

    Render each digit/punctuation with its own advance; never let Unicode
    bidi reorder mixed-script numeric groups. No effect at inference.
    """
    x, y = xy
    for char in label:
        draw.text((x, y), char, font=font, fill=color, anchor="ls", direction="ltr")
        x += draw.textlength(char, font=font, direction="ltr")

def render(path, printed, face, layout, r, level, category, *, legacy=False):
    width, height, x, y, fw, fh, mode = layout
    base = r.randrange(225, 256)
    canvas = Image.new("L", (width, height), base)
    d = ImageDraw.Draw(canvas)
    ink = r.randrange(8, 72)
    small = ImageFont.truetype(str(face), r.choice([17, 19, 21]))
    # Original fake document context and independent layout families.
    d.text((9, 8), ("TEST ONLY", "DUMMY BILL", "فاتورة وهمية", "SAMPLE RECEIPT")[mode % 4],
           font=small, fill=ink, direction="ltr")
    if mode % 3 == 0:
        d.rectangle((x-5, y-5, x+fw+5, y+fh+5), outline=base-42, width=1)
        d.text((max(4, x-100), y+12), "TOTAL", font=small, fill=ink)
    elif mode % 3 == 1:
        d.line((8, y-4, width-8, y-4), fill=base-50, width=1)
        d.text((x+fw+10, y+10), "SAR", font=small, fill=ink)
    else:
        d.line((x-7, y-12, x-7, y+fh+10), fill=base-48, width=1)
        d.text((max(4, x-90), y+fh+5), "المجموع", font=small, fill=ink, direction="rtl")
    if mode % 2 == 0:
        d.line((8, y+fh+12, width-8, y+fh+12), fill=base-30, width=1)
    else:
        d.text((10, height-25), "NO TRANSACTION", font=small, fill=base-92)
    size = r.randint(32, 48)
    is_numeric = all(c in ALPHABET for c in printed)
    font = ImageFont.truetype(str(face), size)
    def length(f):
        return sum(d.textlength(c, font=f, direction="ltr") for c in printed) if is_numeric else d.textlength(printed, font=f, direction="ltr")
    while length(font) > fw-55 and size > 20:
        size -= 2
        font = ImageFont.truetype(str(face), size)
    # The detector region is fixed by layout, NOT derived from a labelled
    # word box. Margin/offset/scale vary; neighboring rules may enter crop.
    pos_x = x + r.randint(17, 29)
    baseline = y + int(fh*.72) + r.randint(-3, 3)
    # Per-glyph geometry, exclusively at generation/audit time (not inference).
    # Bounds are conservative; preserve punctuation and every nonspace glyph.
    glyphs=[]
    if is_numeric:
        gx=pos_x
        for c in printed:
            box=d.textbbox((gx,baseline),c,font=font,anchor="ls",direction="ltr")
            if c!=" " and box[2]>box[0] and box[3]>box[1]:
                glyphs.append((c,box))
            gx+=d.textlength(c,font=font,direction="ltr")
        draw_numeric(d, (pos_x, baseline), printed, font, ink)
    else:
        d.text((pos_x, baseline), printed, font=font, fill=ink, anchor="ls", direction="ltr")
    if category == "occluded":
        # Mask a random plausible stripe through the field or clip its left/right.
        if r.random() < .5:
            a = pos_x + r.randrange(1, 28)
            d.rectangle((a, baseline-size, a+r.randrange(18, 35), baseline+6), fill=base)
        else:
            a = pos_x + r.randrange(15, 53)
            d.rectangle((a, y, a+r.randrange(32, 61), y+fh), fill=base-7)
    dx = r.uniform(-2, 2) * level
    tilt = r.uniform(-.008,.008) * (level+1)
    coeff = (1+r.uniform(-.008,.008)*level, tilt, dx, -tilt/2,
             1+r.uniform(-.008,.008)*level, r.uniform(-1.5,1.5)*level,
             r.uniform(-.000045,.000045)*level, r.uniform(-.00005,.00005)*level)
    # v1 applied large offsets across the entire receipt and allowed positive
    # labels even when the detector crop lost ink. V2 retains distortions but
    # uses a bounded camera transform and rejects cropped positive targets.
    if not legacy:
        coeff=(coeff[0], coeff[1], coeff[2], coeff[3], coeff[4], coeff[5],
               coeff[6]*.38, coeff[7]*.38)
    M=np.array([[coeff[0],coeff[1],coeff[2]],[coeff[3],coeff[4],coeff[5]],[coeff[6],coeff[7],1.]])
    inv=np.linalg.inv(M)
    canvas = canvas.transform(canvas.size, Image.Transform.PERSPECTIVE, coeff, Image.Resampling.BICUBIC, fillcolor=base)
    arr = np.asarray(canvas, dtype=np.float32)
    yy, xx = np.mgrid[:height, :width]
    shadow = (level*.04)*np.exp(-((xx-r.uniform(0,width))**2+(yy-r.uniform(0,height))**2)/(2*75**2))
    noise = np.random.default_rng(r.getrandbits(32)).normal(0,[.4,1.5,3.5,5.8][level],arr.shape)
    arr = arr*(1-shadow-level*.022*xx/width)+noise
    canvas = Image.fromarray(np.clip(arr,0,255).astype(np.uint8))
    if level:
        canvas = canvas.filter(ImageFilter.GaussianBlur([0,.35,.7,1.1][level]))
    if level >= 2:
        scale = [1,1,.81,.66][level]
        canvas = canvas.resize((round(width*scale), round(height*scale)), Image.Resampling.BILINEAR).resize((width,height), Image.Resampling.BICUBIC)
    buf = io.BytesIO()
    canvas.save(buf, "JPEG", quality=[96,85,69,48][level])
    # Nonideal detector crop: independent translations and asymmetric margins.
    jitter = [3,5,7,10][level]
    left = x+r.randint(-jitter-5,jitter)
    top = y+r.randint(-jitter-4,jitter)
    right = x+fw+r.randint(-jitter,jitter+5)
    bottom = y+fh+r.randint(-jitter,jitter+4)
    if category == "occluded" and r.random()<.25:
        left = pos_x+r.randint(9,18)
    crop = Image.open(io.BytesIO(buf.getvalue())).crop((left,top,right,bottom))
    clipped=[]
    for c,(x0,y0,x1,y1) in glyphs:
        points=np.array([[x0,y0,1],[x0,y1,1],[x1,y0,1],[x1,y1,1]]).T
        out=inv@points
        out=out[:2]/out[2]
        if (out[0].min()<max(0,left) or out[0].max()>min(width,right) or
            out[1].min()<max(0,top) or out[1].max()>min(height,bottom)
            or x0<0 or y0<0 or x1>width or y1>height):
            clipped.append(c)
    crop.save(path,"PNG",compress_level=4)
    return [left,top,right,bottom],clipped

def generate(root, output, split):
    output.mkdir(parents=True, exist_ok=False)
    r = random.Random(SEEDS[split])
    rows = []
    for font in sorted(k for k in SPEC["fonts"] if k.startswith(split+"-")):
        for category in VALID + INVALID:
            count = COUNTS[split][category in INVALID]
            for j in range(count):
                pair_seed = r.getrandbits(64) if j%2==0 else pair_seed
                tr = random.Random(pair_seed)
                printed = token(tr,category,split,j)
                expected = printed if category in VALID else None
                if expected is not None:
                    assert AMOUNT.fullmatch(expected), (category, expected)
                level = j % 4
                layout = LAYOUTS[split][r.randrange(len(LAYOUTS[split]))]
                name = hashlib.sha256(str(r.getrandbits(128)).encode()).hexdigest()[:24]+".png"
                # Never change the token, infer a missing digit or crop from its label.
                # Resimulate *camera acquisition* for positive examples whose
                # glyph geometry was clipped; explicit occluded negatives
                # still retain badly cropped/covered fields.
                retries=0
                while True:
                    coords,clipped=render(output/name,printed,root/"fonts"/(font+".ttf"),layout,r,level,category)
                    if expected is None or not clipped:
                        break
                    retries+=1
                    if retries>30:
                        raise RuntimeError("Unable to generate visible positive field")
                rows.append({"image":name,"sha256":sha(output/name),"printed":printed,"expected":expected,
                             "group":category,"font":font,"layout":layout[-1],"level":level,
                             "detector_crop":coords,"pair":str(pair_seed),"geometry_clipped":clipped,"camera_resamples":retries})
    rows.sort(key=lambda row:row["image"])
    manifest=output/"manifest.json"
    write_json(manifest,rows)
    return rows,sha(manifest)


def freeze_train_val(root):
    assert not (root/"v2-seal.json").exists()
    evidence=assets(root,True)
    (root/"data").mkdir(exist_ok=False)
    splits={}
    seen=set()
    for split in ("train","val"):
        rows,manifest=generate(root,root/"data"/split,split)
        digests={v["sha256"] for v in rows}
        assert len(digests)==len(rows) and not seen&digests
        seen|=digests
        assert set(ALPHABET)<=set("".join(v["expected"] or "" for v in rows))
        assert not any(v["geometry_clipped"] for v in rows if v["expected"] is not None)
        splits[split]={"manifest_sha256":manifest,"samples":len(rows),"seed":SEEDS[split],
                       "fonts":sorted(k for k in SPEC["fonts"] if k.startswith(split+"-")),
                       "layouts":[row[-1] for row in LAYOUTS[split]],
                       "resamples":sum(v["camera_resamples"] for v in rows)}
        print("FROZEN_V2",split,splits[split],flush=True)
    assert not (root/"data"/"holdout").exists()
    write_json(root/"v2-seal.json",{"splits":splits,"font_preflight":evidence,
        "alphabet":[{"char":ch,"unicode":f"U+{ord(ch):04X}","ctc_index":i+1} for i,ch in enumerate(ALPHABET)],
        "old_final_seal_metadata_only":OLD_SEAL["splits"]["holdout"],
        "no_holdout_access":True, "no_shared_image_sha256":True,
        "generator_environment":{"pillow":Image.__version__,"numpy":np.__version__,
                                 "raqm":features.version("raqm"),"freetype":features.version("freetype2"),
                                 "jpeg":features.version("libjpeg_turbo")}})

if __name__=="__main__":
    ap=argparse.ArgumentParser()
    ap.add_argument("root",type=Path)
    ap.add_argument("--micro",action="store_true",help="diagnostic only: 256 train and 256 validation fixtures")
    args=ap.parse_args()
    if args.micro:
        COUNTS.update({"train":(8,8),"val":(8,8)})
    args.root.mkdir(parents=True,exist_ok=True)
    freeze_train_val(args.root)
