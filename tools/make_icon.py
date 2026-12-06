"""產生程式圖示：web/assets/icon.png（1024）、icon-256／180／512、packaging/icon.ico。

資料助秘系列的圓角方塊（這套用早餐店的暖橘色），中間是漢堡＋荷包蛋＋冒煙的奶茶杯，
上方「早餐店」標題列，左下角「資料助秘」標籤。字型 tools/fonts/NotoSansTC-VF.ttf（思源黑體，OFL）。
"""
import os

from PIL import Image, ImageDraw, ImageFilter, ImageFont

HERE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
S = 1024


def lerp(a, b, t):
    return tuple(int(a[i] + (b[i] - a[i]) * t) for i in range(3))


def font(size, weight="Black"):
    for p in (os.path.join(HERE, "tools", "fonts", "NotoSansTC-VF.ttf"), r"C:\Windows\Fonts\msjhbd.ttc"):
        try:
            f = ImageFont.truetype(p, size)
            try:
                f.set_variation_by_name(weight)
            except Exception:
                pass
            return f
        except Exception:
            continue
    return ImageFont.load_default()


def shadow(img, draw_fn, blur=16, alpha=110, offset=(8, 14)):
    sh = Image.new("RGBA", img.size, (0, 0, 0, 0))
    draw_fn(ImageDraw.Draw(sh), offset, (40, 20, 0, alpha))
    return Image.alpha_composite(img, sh.filter(ImageFilter.GaussianBlur(blur)))


def main():
    img = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    grad = Image.new("RGBA", (S, S))
    gd = ImageDraw.Draw(grad)
    for y in range(S):
        gd.line([(0, y), (S, y)], fill=lerp((255, 168, 64), (214, 72, 20), y / S) + (255,))
    mask = Image.new("L", (S, S), 0)
    ImageDraw.Draw(mask).rounded_rectangle([40, 40, S - 40, S - 40], radius=220, fill=255)
    img.paste(grad, (0, 0), mask)
    gloss = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    ImageDraw.Draw(gloss).ellipse([-200, -520, S + 200, 420], fill=(255, 255, 255, 40))
    img = Image.alpha_composite(img, Image.composite(gloss, Image.new("RGBA", (S, S)), mask))

    # 盤子
    img = shadow(img, lambda d, o, f: d.ellipse([110 + o[0], 690 + o[1], 760 + o[0], 860 + o[1]], fill=f), blur=20)
    d = ImageDraw.Draw(img)
    d.ellipse([110, 690, 760, 860], fill=(255, 255, 255, 255))
    d.ellipse([170, 715, 700, 835], fill=(245, 240, 232, 255))

    # 漢堡（下層麵包、肉、生菜、起司、上層麵包）
    cx = 400
    img = shadow(img, lambda dd, o, f: dd.rounded_rectangle([170 + o[0], 420 + o[1], 630 + o[0], 780 + o[1]], radius=120, fill=f), blur=22, alpha=90)
    d = ImageDraw.Draw(img)
    d.rounded_rectangle([190, 690, 610, 775], radius=40, fill=(222, 146, 62, 255))           # 下層麵包
    d.rounded_rectangle([175, 625, 625, 700], radius=36, fill=(110, 58, 30, 255))            # 漢堡肉
    for k in range(9):                                                                         # 生菜
        x = 175 + k * 52
        d.ellipse([x - 10, 600, x + 52, 650], fill=(82, 178, 62, 255))
    d.polygon([(185, 600), (615, 600), (560, 660), (480, 610), (400, 668), (320, 612), (240, 660)], fill=(255, 205, 50, 255))  # 起司
    d.pieslice([180, 380, 620, 700], 180, 360, fill=(235, 160, 70, 255))                        # 上層麵包
    d.rectangle([180, 538, 620, 612], fill=(235, 160, 70, 255))
    d.pieslice([200, 395, 600, 660], 200, 300, fill=(248, 190, 105, 255))                        # 麵包亮面
    for x, y in [(290, 470), (360, 440), (430, 455), (500, 480), (330, 515), (460, 510), (395, 495)]:   # 芝麻
        d.ellipse([x - 10, y - 6, x + 10, y + 6], fill=(255, 246, 220, 255))

    # 奶茶杯＋吸管＋熱氣
    img = shadow(img, lambda dd, o, f: dd.polygon([(640 + o[0], 470 + o[1]), (880 + o[0], 470 + o[1]), (850 + o[0], 830 + o[1]), (670 + o[0], 830 + o[1])], fill=f), blur=18, alpha=100)
    d = ImageDraw.Draw(img)
    d.rectangle([742, 300, 768, 520], fill=(230, 57, 70, 255))                                  # 吸管
    d.polygon([(640, 470), (880, 470), (850, 830), (670, 830)], fill=(255, 255, 255, 255))
    d.polygon([(652, 560), (868, 560), (852, 820), (668, 820)], fill=(196, 140, 90, 255))       # 奶茶
    for x, y in [(700, 760), (760, 785), (815, 755), (730, 715), (800, 705)]:                  # 珍珠
        d.ellipse([x - 16, y - 16, x + 16, y + 16], fill=(60, 34, 20, 255))
    d.rounded_rectangle([628, 452, 892, 488], radius=14, fill=(255, 240, 225, 255))             # 杯蓋
    d.rounded_rectangle([665, 600, 855, 670], radius=12, fill=(255, 255, 255, 230))            # 標籤
    d.text((760, 635), "早安", font=font(46), fill=(214, 72, 20, 255), anchor="mm")

    # 標題列
    img = shadow(img, lambda dd, o, f: dd.rounded_rectangle([180 + o[0], 96 + o[1], 844 + o[0], 236 + o[1]], radius=50, fill=f), blur=14, alpha=90)
    d = ImageDraw.Draw(img)
    d.rounded_rectangle([180, 96, 844, 236], radius=50, fill=(90, 46, 18, 255), outline=(255, 214, 140, 255), width=6)
    d.text((512, 162), "早餐店", font=font(96), fill=(255, 255, 255, 255), anchor="mm")
    # 左下「資料助秘」
    d.rounded_rectangle([96, 880, 470, 960], radius=34, fill=(255, 255, 255, 240))
    d.text((283, 919), "資料助秘", font=font(54), fill=(150, 60, 10, 255), anchor="mm")

    out = os.path.join(HERE, "web", "assets")
    os.makedirs(out, exist_ok=True)
    img.save(os.path.join(out, "icon.png"))
    for n in (512, 256, 192, 180, 57):
        img.resize((n, n), Image.LANCZOS).save(os.path.join(out, "icon-%d.png" % n))
    os.makedirs(os.path.join(HERE, "packaging"), exist_ok=True)
    img.save(os.path.join(HERE, "packaging", "icon.ico"), sizes=[(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)])
    print("ok")


if __name__ == "__main__":
    main()
