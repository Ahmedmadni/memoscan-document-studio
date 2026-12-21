from pathlib import Path
import struct, sys, zlib
W,H=480,640
COLORS=((213,42,38),(25,183,68),(25,75,222))
LETTERS=(("  #  "," # # ","#   #","#####","#   #"),("#### ","#   #","#### ","#   #","#### "),(" ####","#    ","#    ","#    "," ####"))
def chunk(name,data):
    return struct.pack(">I",len(data))+name+data+struct.pack(">I",zlib.crc32(name+data))
def make(i):
    lines=[]
    for y in range(H):
        row=bytearray()
        for x in range(W):
            if not (27<=x<W-27 and 28<=y<H-28): color=(38,43,50)
            elif 70<=x<410 and 108<=y<132:
                # Neutral registration strip anchors per-channel auto exposure.
                color=(19,19,19)
            elif 100<=x<380 and 196<=y<446:
                color=COLORS[i]
                xx,yy=(x-190)//20,(y-270)//20
                if 0<=xx<5 and 0<=yy<5 and LETTERS[i][yy][xx]=="#": color=(255,255,255)
            else: color=(245,245,237)
            row.extend(color)
        lines.append(b'\x00'+row)
    header=struct.pack(">2I5B",W,H,8,2,0,0,0)
    return b'\x89PNG\r\n\x1a\n'+chunk(b'IHDR',header)+chunk(b'IDAT',zlib.compress(b''.join(lines)))+chunk(b'IEND',b'')
if __name__=="__main__":
    out=Path(sys.argv[1]);out.mkdir(parents=True,exist_ok=True)
    for i,label in enumerate("ABC"): (out/f"Waraqah-QA-{label}.png").write_bytes(make(i))
