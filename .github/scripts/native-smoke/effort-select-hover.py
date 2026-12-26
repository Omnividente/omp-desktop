#!/usr/bin/env python3
"""Read-only comparison of native released/hover menu crops; normalize only the
visually highlighted Off row for auxiliary OCR, never the raw evidence."""
from collections import Counter
import json
import sys
from PIL import Image, ImageChops

KEYS = ["off", "low", "medium", "high", "xhigh"]


def require(value, code):
    if not value:
        raise RuntimeError(code)


def ints(values, count):
    return isinstance(values, (list, tuple)) and len(values) == count and all(
        type(n) is int and 0 <= n <= 2000 for n in values)


def normalize(released, hovered, region, rows, point):
    require(ints(region, 4) and ints(point, 2), "crop-geometry")
    left, top, right, bottom = region
    require(0 < right-left <= 600 and 0 < bottom-top <= 650 and
            released.size == hovered.size == (right-left, bottom-top), "crop-size")
    require(isinstance(rows, list) and len(rows) == 5 and
            all(isinstance(row, dict) for row in rows) and
            [row.get("key") for row in rows] == KEYS, "released-rows")
    local = []
    for row in rows:
        box = row.get("box")
        require(ints(box, 4), "released-box")
        x, y, w, h = box
        x, y = x-left, y-top
        require(0 <= x < x+w <= released.width and
                0 <= y < y+h <= released.height and w >= 3 and h >= 4, "released-box")
        local.append((x, y, w, h))
    require(all(7 <= b[1]-a[1] <= 80 for a,b in zip(local,local[1:])) and
            max(b[0] for b in local)-min(b[0] for b in local) <= 35, "released-alignment")
    ox, oy, ow, oh = local[0]
    px, py = point[0]-left, point[1]-top
    require(ox <= px < ox+ow and oy <= py < oy+oh, "off-point")

    released, hovered = released.convert("RGB"), hovered.convert("RGB")
    difference = ImageChops.difference(released, hovered)
    band = difference.getbbox()
    require(band is not None, "no-highlight")
    x0, y0, x1, y1 = band
    bw, bh = x1-x0, y1-y0
    # In the actual GTK state the only changed pixels are one rectangular blue
    # highlight over the exact existing Off row. Geometry comes from the
    # released OCR row, not a hard-coded screen coordinate.
    require(1 <= ox-x0 <= 20 and 1 <= oy-y0 <= 12 and
            x1 >= ox+ow+1 and 1 <= y1-(oy+oh) <= 12 and
            y1 < local[1][1] and max(w for _,_,w,_ in local)+4 <= bw <= 320 and
            oh+2 <= bh <= 50 and x0 <= px < x1 and y0 <= py < y1, "highlight-geometry")
    require(all(y >= y1 or y+h <= y0 for _,y,_,h in local[1:]), "other-row-overlap")
    area = bw*bh
    changed = sum(max(p)>0 for p in difference.crop(band).getdata())
    require(changed == area, "highlight-not-rectangular")

    old = list(released.crop(band).getdata())
    new = list(hovered.crop(band).getdata())
    (white, white_count), = Counter(old).most_common(1)
    (blue, blue_count), = Counter(new).most_common(1)
    r,g,b = blue
    require(min(white) >= 250 and max(white)-min(white) <= 2 and
            white_count*100 >= area*90 and blue_count*100 >= area*90 and
            r <= 110 and g >= r+30 and b >= g+25 and b >= 170, "highlight-colors")

    # GTK antialiases white text against the saturated blue selection color.
    # Invert the foreground coverage in the observed red channel only. Compare
    # every normalized pixel against the independently visible released glyph;
    # changed words, movement, or a foreign overlay cannot be normalized away.
    grey = [max(0,min(255,round((255-p[0])*255/(255-r)))) for p in new]
    errors = [max(abs(v-c) for c in p) for v,p in zip(grey,old)]
    maximum, total = max(errors), sum(errors)
    require(maximum <= 4 and total <= area, "highlight-glyph-changed")
    glyph = [(x0+i%bw, y0+i//bw) for i,v in enumerate(grey) if v < 150]
    require(len(glyph) >= 12 and
            all(ox <= x < ox+ow and oy <= y < oy+oh for x,y in glyph), "highlight-glyph-geometry")

    normalized = hovered.copy()
    ink = Image.new("L", (bw,bh))
    ink.putdata(grey)
    normalized.paste(ink.convert("RGB"), band)
    # No crop besides the verified changed band's pixels is altered.
    result = {"status":"normalized","band":[x0+left,y0+top,bw,bh],
              "changedPixels":changed,"background":list(blue),
              "releasedDominantPixels":white_count,"hoverDominantPixels":blue_count,
              "glyphDarkPixels":len(glyph),"maxGrayError":maximum,"totalGrayError":total,
              "otherFourRowsUnchanged":True}
    return normalized.resize((normalized.width*3,normalized.height*3)), result


def main():
    try:
        require(len(sys.argv)==7, "arguments")
        with Image.open(sys.argv[1]) as released, Image.open(sys.argv[2]) as hovered:
            image,result=normalize(released,hovered,json.loads(sys.argv[4]),
                                   json.loads(sys.argv[5]),json.loads(sys.argv[6]))
        # This is a private temporary OCR image, not a native evidence artifact.
        with open(sys.argv[3],"xb") as target:
            image.save(target,format="PNG")
    except RuntimeError as err:
        code=str(err)
        result={"status":"rejected","code":code if len(code)<64 and
                all(c.isascii() and (c.islower() or c=="-") for c in code) else "normalization-error"}
    except Exception:
        result={"status":"rejected","code":"normalization-error"}
    print(json.dumps(result,separators=(",",":"),ensure_ascii=True))


if __name__=="__main__":
    main()
