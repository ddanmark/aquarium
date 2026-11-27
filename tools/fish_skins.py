"""品种花纹：把「这条鱼该长什么样」写成顶点色规则。

坐标见 paint_fish：u=0 吻端 → 1 尾鳍末端；h=0 脊线，正=背侧；两者都按体长归一化。
通用解剖锚点（大多数鱼适用，个别品种在函数里调）：
    u 0.00-0.05  吻端        u 0.05-0.08  眼睛
    u 0.13-0.16  鳃盖后缘    u 0.32-0.36  背鳍起点
    u 0.55-0.65  臀鳍起点    u 0.86        尾柄
    u 0.90-1.00  尾鳍

**绘制顺序必须遵守**（踩过的坑）：
    ① 底色 → ② 背深腹浅的立体明暗 → ③ 花纹 → ④ 眼睛 → ⑤ 鳍（最后统一刷）
花纹如果画在②之前，会被「腹部提亮」整片擦掉（宝莲灯的红带、红绿灯的红带都栽在这）。

花纹**不**用「只在躯干」的掩码去裁剪：那是按顶点分类算的，头部薄片偶尔会被
误判成鳍，贴图上就出现一道道没画到的白痕（熊猫鼠头斑上那道「Z」）。正确做法是
让花纹铺过去，最后一步把整片鳍统一刷成鳍色 —— 交界处是「鳍色 vs 花纹色」的
自然过渡，而不是突兀的白缝。

每个函数接收已 load 的 paint_fish.Fish，就地改 f.col，返回 f。调用方负责 f.save()。
"""
import numpy as np

from paint_fish import smoothstep as ss

INK = '#1c1a22'


def body(f):
    """躯干掩码（排除所有鳍）"""
    return 1 - f.fin_mask()


def fin_rays(f, color='#000000', alpha=0.16, n=30, dark=0.55):
    """鳍条：在鳍膜上沿体轴方向画一圈细密短纹。

    侧视投影下，鳍条正好落在「u 方向的窄条」上 —— 贴图上一竖线，贴到鳍上就是
    从鳍根射向鳍缘的一根鳍条。不加这个，鳍是一片平色，配上模型自带的鳍条起伏，
    渲出来像揉皱的纸（刚果灯最明显）。"""
    fin = f.fin_mask()
    if fin.max() < 0.5:
        return f
    for i in range(n):
        u0 = 0.02 + i * (0.96 / n)
        f.band(u0, u0 + 0.24 / n, color, soft=0.0015, alpha=alpha, only=fin)
    # 鳍缘再压一道暗边，让鳍有厚度
    return f


def eyes(f, u=None, h=None, r=0.0135, iris='#c8b070', ring=None, pupil='#0d0d12'):
    """画眼睛；u/h 不传就用几何自动定位（见 paint_fish.Fish.eye_hint）。"""
    if u is None or h is None:
        eu, eh = f.eye_hint()
        u = eu if u is None else u
        h = eh if h is None else h
    return f.eye_at(u, h, r, iris=iris, ring=ring, pupil=pupil)


# ================================================================ 孔雀鱼
def guppy(f):
    """青绿基础型：银蓝前身 → 体侧青绿金属光，大扇尾布满深色斑点。
    尾鳍是卖点：斑点必须压在尾扇上，尾扇大小由 shape_guppy 放大。"""
    b = body(f)
    caudal, dorsal, anal = f.u_range(0.892, 1.0, 0.006), f.fin_mask('dorsal'), f.fin_mask('anal')

    f.fill('#a8d4d6')
    f.grad_u('#c2e0e0', '#3f9fa8', 0.12, 0.62, power=1.2)
    f._mix(f.h_range(-0.02, 0.30, 0.03), '#2f7280', 0.55)
    f._mix(f.h_range(-0.20, -0.055, 0.03), '#e8f4f2', 0.75)
    f.scale_glimmer(0.16, 0.82, 0.052, '#b0e8e4', alpha=0.30)

    f._mix(np.ones(f.n), '#4fb2b6', only=caudal)
    # 尾扇上的纹路必须画成「沿 u 的窄条」：侧视投影会把尾鳍压成一条，u 方向的
    # 窄条贴上去正好是从尾柄射向鳍缘的放射纹；用圆斑点会被拉成斑马纹。
    for k in range(18):
        u0 = 0.900 + k * 0.0056
        f.band(u0, u0 + 0.0022, '#1a3848', soft=0.0008, alpha=0.55, only=caudal)
    f._mix(ss(0.978, 1.0, f.u) * 0.45, '#15303c', only=caudal)

    f._mix(np.ones(f.n), '#57b8bc', only=dorsal)
    f.spots(20, 0.010, '#1a3848', seed=23, u0=0.32, u1=0.60, h0=0.09, h1=0.42,
            soft=0.007, alpha=0.8, jitter=0.5)
    f._mix(np.ones(f.n), '#86c8cc', only=anal)
    f._mix(ss(0.05, 0.22, np.abs(f.h)) * 0.22, '#2a5560', only=anal)

    eyes(f, 0.058, 0.020, 0.0165, iris='#d8c078', ring='#8fa2a8')
    f.seg(0.140, 0.070, 0.160, -0.055, 0.0045, '#8fc0c4', soft=0.006, alpha=0.45)
    return f


def guppy_snake(f):
    """蛇纹黄：金黄底 + 黑褐蛇皮网纹（体侧与尾扇都有），大尾。
    蛇纹 = 交错的短弧网，不是圆点 —— 画成圆点就变豹纹了。"""
    b = body(f)
    caudal, dorsal, anal = f.u_range(0.892, 1.0, 0.006), f.fin_mask('dorsal'), f.fin_mask('anal')

    f.fill('#e8cf86')
    f.grad_u('#f2dfa8', '#d8b45e', 0.10, 0.60, power=1.2)
    f._mix(f.h_range(-0.02, 0.30, 0.03), '#c09a52', 0.45)
    f._mix(f.h_range(-0.20, -0.055, 0.03), '#f8f0cc', 0.70)

    for row in range(9):
        h0 = -0.095 + row * 0.026
        for col in range(13):
            u0 = 0.135 + col * 0.056 + (0.028 if row % 2 else 0)
            if u0 > 0.90:
                continue
            f.seg(u0, h0, u0 + 0.028, h0 + 0.014, 0.0050, '#2a2318',
                  soft=0.006, alpha=0.86)

    f._mix(np.ones(f.n), '#e4c877', only=caudal)
    for k in range(20):
        u0 = 0.898 + k * 0.0051
        f.band(u0, u0 + 0.0020, '#2a2318', soft=0.0007, alpha=0.62, only=caudal)

    f._mix(np.ones(f.n), '#e8cf86', only=dorsal)
    f._mix(ss(0.12, 0.45, f.h) * 0.5, '#2a2318', alpha=0.6, only=dorsal)
    f._mix(np.ones(f.n), '#ecd79a', only=anal)
    f._mix(ss(0.04, 0.18, np.abs(f.h)) * 0.25, '#2a2318', only=anal)

    eyes(f, 0.058, 0.020, 0.0165, iris='#e0b850', ring='#8a7a4a')
    return f


def guppy_blue(f):
    """蓝草尾：深蓝身 + 亮蓝尾扇，尾上密布草尾斑点。"""
    b = body(f)
    caudal, dorsal = f.u_range(0.892, 1.0, 0.006), f.fin_mask('dorsal')
    f.fill('#7fb0dc')
    f.grad_u('#b0cce8', '#2a4f9c', 0.10, 0.60, power=1.2)
    f._mix(f.h_range(-0.02, 0.30, 0.03), '#1c3a72', 0.55)
    f._mix(f.h_range(-0.20, -0.055, 0.03), '#dceaf6', 0.70)
    f.scale_glimmer(0.16, 0.82, 0.052, '#9fd0f4', alpha=0.32)
    f._mix(np.ones(f.n), '#3f7fd0', only=caudal)
    for k in range(18):
        u0 = 0.900 + k * 0.0056
        f.band(u0, u0 + 0.0022, '#10265c', soft=0.0008, alpha=0.55, only=caudal)
    f._mix(ss(0.978, 1.0, f.u) * 0.45, '#0e2050', only=caudal)
    f._mix(np.ones(f.n), '#4a86cc', only=dorsal)
    f.spots(16, 0.010, '#12285e', seed=32, u0=0.32, u1=0.60, h0=0.09, h1=0.42, alpha=0.8)
    eyes(f, 0.058, 0.020, 0.0165, iris='#d8c078', ring='#6f8faf')
    return f


# ================================================================ 鼠鱼
def cory_panda(f):
    """熊猫鼠：淡粉白底 + 三块黑（头、腰后、尾柄）+ 深色背鳍。
    黑块之间必须断开留白 —— 连成一条就成了「腹部到尾部的大黑线」，正是要修的问题。"""
    b = body(f)
    dorsal, caudal, anal = f.fin_mask('dorsal'), f.u_range(0.892, 1.0, 0.006), f.fin_mask('anal')
    f.fill('#ece3da')
    f._mix(f.h_range(0.00, 0.30, 0.03), '#dccfc2', 0.45)
    f._mix(f.h_range(-0.16, -0.045, 0.025), '#f8f4ef', 0.85)
    f.scale_glimmer(0.20, 0.80, 0.070, '#ffffff', alpha=0.12)

    f.band(0.008, 0.120, '#232228', soft=0.009, h0=-0.065, h1=0.32)
    f.band(0.575, 0.720, '#232228', soft=0.009, h0=-0.075, h1=0.32)

    f._mix(np.ones(f.n), '#3e3c46', only=dorsal)
    f._mix(ss(0.34, 0.24, f.u) * 0.85, '#232228', only=dorsal)
    f._mix(ss(0.86, 0.93, f.u) * (1 - ss(0.97, 1.0, f.u)) * 0.55, '#4a4952', only=caudal)
    f._mix(np.ones(f.n), '#e4ded4', only=anal)

    eyes(f, 0.072, 0.030, 0.0165, iris='#1a1a20', ring='#9a989e', pupil='#000000')
    return f


def cory_albino(f):
    """白鼠（白化熊猫鼠）：全身乳白、鳍也奶白、红眼。不能留任何黑块。"""
    b = body(f)
    dorsal, caudal, anal = f.fin_mask('dorsal'), f.u_range(0.892, 1.0, 0.006), f.fin_mask('anal')
    f.fill('#f4efe6')
    f._mix(f.h_range(0.00, 0.30, 0.03), '#e8dfd0', 0.40)
    f._mix(f.h_range(-0.16, -0.045, 0.025), '#fdfbf7', 0.85)
    f.scale_glimmer(0.20, 0.80, 0.070, '#ffffff', alpha=0.16)
    for m in (dorsal, anal, caudal):
        f._mix(np.ones(f.n), '#f7f2e9', only=m)
        f._mix(ss(0.22, 0.70, np.abs(f.h)) * 0.16, '#e4d4be', only=m)
    eyes(f, 0.072, 0.030, 0.0175, iris='#e2604c', ring='#f6c4b4', pupil='#a82818')
    return f


def cory_pepper(f):
    """花椒鼠：灰褐底 + 全身均匀撒满小黑点 + 背鳍黑斑。
    点必须「小而均匀」，成块就变熊猫鼠了。"""
    b = body(f)
    dorsal, caudal, anal = f.fin_mask('dorsal'), f.u_range(0.892, 1.0, 0.006), f.fin_mask('anal')
    f.fill('#cabda6')
    f.grad_u('#d8ccb8', '#b4a488', 0.15, 0.78)
    f._mix(f.h_range(0.00, 0.30, 0.03), '#a89878', 0.45)
    f._mix(f.h_range(-0.16, -0.045, 0.025), '#ece4d4', 0.70)
    f.spots(130, 0.0072, '#2e2a26', seed=17, u0=0.05, u1=0.90, h0=-0.14, h1=0.14,
            soft=0.0045, alpha=0.90, jitter=0.45)
    f.spots(55, 0.0068, '#26231f', seed=18, u0=0.10, u1=0.88, h0=0.03, h1=0.18,
            soft=0.0045, alpha=0.85, jitter=0.45)
    f._mix(np.ones(f.n), '#b8ac94', only=dorsal)
    f.spots(24, 0.012, '#282520', seed=19, u0=0.30, u1=0.70, h0=0.10, h1=0.36,
            soft=0.007, alpha=0.85)
    f._mix(np.ones(f.n), '#dcd3c4', only=anal)
    f._mix(np.ones(f.n), '#d4cbb8', only=caudal)
    f.spots(16, 0.009, '#3a362e', seed=20, u0=0.91, u1=1.0, h0=-0.22, h1=0.22, alpha=0.55)
    eyes(f, 0.072, 0.030, 0.0165, iris='#8a7a4a', ring='#c0b49e')
    return f


def julii(f):
    """茉莉豹鼠：银白底 + 细密黑点 + 体侧一条细黑纵带（从头后贯穿到尾柄）。
    用户明确：黑带是「从腹部到尾部」的方向，即沿体轴的一条 —— 不是竖条纹。"""
    b = body(f)
    dorsal, caudal, anal = f.fin_mask('dorsal'), f.u_range(0.892, 1.0, 0.006), f.fin_mask('anal')
    f.fill('#eae6dc')
    f._mix(f.h_range(0.00, 0.30, 0.03), '#dad4c6', 0.35)
    f._mix(f.h_range(-0.16, -0.045, 0.025), '#fcfaf5', 0.80)
    # 点数从 165 降到 90、半径放大到 0.007：原来点太密太小，远看连成一片灰，
    # 反而看不出「身上撒满黑点」。黑带用绝对高度画，跟着脊线走会变成波浪。
    f.spots(90, 0.0072, '#2b2822', seed=41, u0=0.04, u1=0.92, h0=-0.15, h1=0.15,
            soft=0.0030, alpha=0.88, jitter=0.45)
    if hasattr(f, 'h_abs'):
        _h = f.h
        f.h = f.h_abs
        f.band(0.125, 0.872, '#242028', soft=0.006, h0=-0.070, h1=-0.030)
        f.band(0.135, 0.865, '#151318', soft=0.005, h0=-0.065, h1=-0.036, alpha=0.7)
        f.h = _h
    else:
        f.band(0.125, 0.872, '#242028', soft=0.007, h0=-0.018, h1=0.026)
        f.band(0.135, 0.865, '#151318', soft=0.006, h0=-0.008, h1=0.016, alpha=0.7)
    f._mix(np.ones(f.n), '#e6e0d4', only=dorsal)
    f.spots(22, 0.0105, '#2c2a24', seed=42, u0=0.30, u1=0.70, h0=0.10, h1=0.34,
            soft=0.006, alpha=0.78)
    f._mix(np.ones(f.n), '#eeeae0', only=anal)
    f._mix(np.ones(f.n), '#eae6dc', only=caudal)
    f.spots(18, 0.008, '#3a3630', seed=43, u0=0.91, u1=1.0, h0=-0.22, h1=0.22, alpha=0.5)
    eyes(f, 0.070, 0.030, 0.0165, iris='#3a3630', ring='#b8b0a0')
    return f


def bronzecory(f):
    """青铜鼠：金属青铜绿身，无斑点，鳍淡色。"""
    b = body(f)
    f.fill('#a8a084')
    f.grad_u('#c0b898', '#7e8268', 0.12, 0.72)
    f._mix(f.h_range(0.00, 0.30, 0.03), '#6a7258', 0.50)
    f._mix(f.h_range(-0.16, -0.045, 0.025), '#dcd6bc', 0.70)
    f._mix(f.side() * ss(0.00, 0.09, f.h) * 0.30, '#8fa878')
    for m, c in ((f.fin_mask('dorsal'), '#c0b898'), (f.fin_mask('anal'), '#ccc4a8'),
                 (f.u_range(0.892, 1.0, 0.006), '#c8c0a4')):
        f._mix(np.ones(f.n), c, only=m)
    eyes(f, 0.070, 0.030, 0.0165, iris='#8a7a4a', ring='#c8c0a0')
    return f


# ================================================================ 灯鱼
def cardinal(f):
    """宝莲灯：深蓝背带（脊线以上铺满）+ 鲜红腹带（贯穿到尾柄）+ 头银。
    与红绿灯的差别：红要「从头到尾」，蓝要「更深更满」。"""
    b = body(f)
    f.fill('#dfe8e8')
    f._mix(f.h_range(-0.20, -0.075, 0.03), '#f4f8f6', 0.85)
    f._mix(f.h_range(0.02, 0.30, 0.03), '#c8d8dc', 0.30)

    f.band(0.070, 0.905, '#12309a', soft=0.010, h0=0.000, h1=0.40)
    f.band(0.080, 0.895, '#0b2488', soft=0.008, h0=0.012, h1=0.40, alpha=0.75)
    f.band(0.085, 0.890, '#2a5ae8', soft=0.007, h0=0.004, h1=0.030, alpha=0.9)

    # 蓝红之间一道银白分界线 —— 宝莲灯最标志性的结构，缺了就像两块色纸拼的
    f.band(0.075, 0.950, '#e8f0ee', soft=0.006, h0=-0.004, h1=0.010, alpha=0.85)
    f.band(0.085, 0.945, '#e0121e', soft=0.009, h0=-0.115, h1=-0.004)
    f.band(0.095, 0.940, '#f8202a', soft=0.008, h0=-0.090, h1=-0.010, alpha=0.8)
    f._mix(f.h_range(-0.20, -0.112, 0.008), '#f2f6f4', 0.9)

    for m, c in ((f.fin_mask('dorsal'), '#d2e0e6'), (f.fin_mask('anal'), '#dce8ec')):
        f._mix(np.ones(f.n), c, only=m)
    # 尾鳍用浅红而不是透明的浅蓝：宝莲灯的红是「从头贯穿到尾鳍」的，
    # 尾鳍刷成浅蓝会在尾柄处把红带截断，看着红只到身体后部。
    f._mix(np.ones(f.n), '#e04048', only=f.u_range(0.892, 1.0, 0.006), alpha=0.62)
    f._mix(np.ones(f.n), '#e01824', only=f.fin_mask('anal'), alpha=0.40)
    eyes(f, 0.060, 0.024, 0.0150, iris='#c8b878', ring='#9cb0b4')
    return f


def neon(f):
    """红绿灯：亮青蓝带只到背鳍下方就断，红色只在下半身后段。
    刻意与宝莲灯拉开距离：蓝更亮更短、红更靠后更短、前半腹银白。"""
    b = body(f)
    f.fill('#e6eeee')
    f._mix(f.h_range(-0.20, -0.070, 0.03), '#f8fbfa', 0.85)
    f._mix(f.h_range(0.02, 0.30, 0.03), '#d0dcde', 0.35)
    f.band(0.075, 0.578, '#3fd0e8', soft=0.010, h0=0.006, h1=0.088)
    f.band(0.080, 0.570, '#8ceaf6', soft=0.007, h0=0.022, h1=0.072, alpha=0.75)
    f.band(0.505, 0.925, '#e41e2a', soft=0.011, h0=-0.095, h1=0.006)
    f.band(0.530, 0.915, '#f83840', soft=0.010, h0=-0.075, h1=-0.004, alpha=0.75)
    f._mix(f.h_range(-0.20, -0.092, 0.008), '#f5f9f7', 0.9)
    for m, c in ((f.fin_mask('dorsal'), '#d6e8ec'), (f.fin_mask('anal'), '#e6f2f4'),
                 (f.u_range(0.892, 1.0, 0.006), '#dcecf0')):
        f._mix(np.ones(f.n), c, only=m)
    eyes(f, 0.060, 0.024, 0.0150, iris='#c8b878', ring='#a8bcc0')
    return f


def whitecloud(f):
    """白云金丝：银白半透明身 + 背脊橄榄 + 体侧一条亮蓝绿纵线 + 尾柄黑点，
    各鳍带红斑、鳍尖白。原模型鳍糊成黄橙、吻部钝，这里全部重铺。"""
    b = body(f)
    dorsal, anal, caudal = f.fin_mask('dorsal'), f.fin_mask('anal'), f.u_range(0.892, 1.0, 0.006)
    f.fill('#e9eeec')
    f.grad_u('#f2f6f4', '#cfdcd8', 0.22, 0.88)
    f._mix(f.h_range(0.02, 0.30, 0.03), '#8a9a78', 0.55)
    f._mix(f.h_range(-0.16, -0.045, 0.025), '#f8fbf8', 0.85)
    f.band(0.075, 0.888, '#3f9aa8', soft=0.009, h0=-0.014, h1=0.018)
    f.band(0.080, 0.882, '#7fd8d4', soft=0.006, h0=-0.006, h1=0.010, alpha=0.75)
    f.circle(0.858, 0.002, 0.019, '#2a2a30', soft=0.008, alpha=0.85)
    for m in (dorsal, anal, caudal):
        f._mix(np.ones(f.n), '#eef0e8', only=m)
        f._mix(ss(0.16, 0.55, np.abs(f.h)) * 0.35, '#e8c890', only=m)
    f._mix(ss(0.918, 0.952, f.u) * (1 - ss(0.970, 0.996, f.u)), '#dc4638', 0.80, only=caudal)
    f._mix(ss(0.970, 0.996, f.u), '#fdfaf4', 0.92, only=caudal)
    f._mix(ss(0.16, 0.32, f.h) * (1 - ss(0.36, 0.44, f.h)), '#dc4638', 0.65, only=dorsal)
    eyes(f, 0.056, 0.024, 0.0135, iris='#c8b878', ring='#a8b4b0')
    return f


def blacktetra(f):
    """黑尾大勾：银白身 + 一条「细」黑纵线（沿体侧下半、贴近腹部走），
    尾鳍上下叶各一块黑勾，其余鳍淡色。
    用户明确：线太粗、且要延续到腹部最下方 —— 所以主线下移并收窄。"""
    b = body(f)
    caudal, anal, dorsal = f.u_range(0.892, 1.0, 0.006), f.fin_mask('anal'), f.fin_mask('dorsal')
    f.fill('#e9eeea')
    f.grad_u('#f3f5f1', '#c8d2ce', 0.15, 0.82)
    f._mix(f.h_range(0.02, 0.30, 0.03), '#a2b0a8', 0.35)
    f._mix(f.h_range(-0.16, -0.045, 0.025), '#f8faf6', 0.85)
    f.scale_glimmer(0.18, 0.84, 0.060, '#ffffff', alpha=0.18)
    f.band(0.115, 0.918, '#1e1e26', soft=0.0060, h0=-0.062, h1=-0.028)
    f.band(0.210, 0.880, '#2e2e36', soft=0.0055, h0=-0.125, h1=-0.108, alpha=0.70)
    f._mix(np.ones(f.n), '#e0e7e3', only=caudal)
    f._mix(ss(0.915, 0.955, f.u) * ss(0.030, 0.090, f.h), '#191920', 0.92, only=caudal)
    f._mix(ss(0.915, 0.955, f.u) * ss(-0.030, -0.090, f.h), '#191920', 0.92, only=caudal)
    f._mix(np.ones(f.n), '#dde5e1', only=dorsal)
    f._mix(np.ones(f.n), '#e5ebe7', only=anal)
    f._mix(ss(0.10, 0.28, np.abs(f.h)) * 0.22, '#2a2a32', only=anal)
    eyes(f, 0.060, 0.022, 0.0145, iris='#c0b070', ring='#98a49c')
    return f


def tigerbarb(f):
    """虎皮鱼：金黄底 + 四道黑竖带（眼、鳃后、体侧中、尾柄）+ 红鳍。
    「四道」是它名字的来源，少一道就串味。"""
    b = body(f)
    f.fill('#e8c060')
    f.grad_u('#f2d078', '#d8a840', 0.15, 0.72)
    f._mix(f.h_range(0.02, 0.30, 0.03), '#c89838', 0.42)
    f._mix(f.h_range(-0.16, -0.045, 0.025), '#f8e4ac', 0.60)
    for u0, u1 in ((0.034, 0.084), (0.150, 0.212), (0.462, 0.524), (0.744, 0.806)):
        f.band(u0, u1, '#26241e', soft=0.011, h0=-0.16, h1=0.22)
        f.band(u0 + 0.007, u1 - 0.007, '#121016', soft=0.009, h0=-0.14, h1=0.20,
               alpha=0.80)
    for m in (f.fin_mask('dorsal'), f.fin_mask('anal'), f.u_range(0.892, 1.0, 0.006)):
        f._mix(np.ones(f.n), '#e05c34', only=m, alpha=0.88)
    f._mix(ss(0.90, 0.96, f.u) * 0.45, '#f0895a', only=f.u_range(0.892, 1.0, 0.006))
    eyes(f, 0.046, 0.020, 0.0145, iris='#d8b050', ring='#a87838')
    return f


# ================================================================ 卵胎生
def molly(f):
    """黑玛丽：通体墨黑（含鳍），只留一点鳞面反光。体型靠 shape_molly 压瘦。"""
    b = body(f)
    f.fill('#26262c')
    f.grad_u('#343440', '#191920', 0.20, 0.85)
    f._mix(f.h_range(0.02, 0.30, 0.03), '#3e3e4a', 0.30)
    f._mix(f.h_range(-0.20, -0.05, 0.03), '#33333c', 0.25)
    f.scale_glimmer(0.16, 0.84, 0.062, '#4e4e5c', alpha=0.35)
    for m in (f.fin_mask('dorsal'), f.fin_mask('anal'), f.u_range(0.892, 1.0, 0.006)):
        f._mix(np.ones(f.n), '#2a2a32', only=m)
        f._mix(ss(0.14, 0.55, np.abs(f.h)) * 0.18, '#42424e', only=m)
    eyes(f, 0.058, 0.020, 0.0155, iris='#8a8278', ring='#4a4a52')
    return f


def swordtail(f):
    """红箭鱼：橙红身 + 体侧红带，公鱼尾鳍下叶拖出长「剑」（几何由 shape_sword 拉）。"""
    b = body(f)
    caudal = f.u_range(0.892, 1.0, 0.006)
    f.fill('#ea6c48')
    f.grad_u('#f28858', '#c8442e', 0.15, 0.72)
    f._mix(f.h_range(0.02, 0.30, 0.03), '#bc3c28', 0.45)
    f._mix(f.h_range(-0.16, -0.045, 0.025), '#f8cca8', 0.60)
    f.band(0.115, 0.900, '#e02818', soft=0.013, h0=-0.028, h1=0.042, alpha=0.70)
    f.scale_glimmer(0.15, 0.84, 0.062, '#ffc0a0', alpha=0.28)
    f._mix(np.ones(f.n), '#e87a52', only=caudal)
    f._mix(ss(0.005, -0.10, f.h), '#dc1c14', 0.92, only=caudal)
    f._mix(ss(0.005, 0.10, f.h) * 0.35, '#f4b494', only=caudal)
    f._mix(np.ones(f.n), '#e87050', only=f.fin_mask('dorsal'))
    eyes(f, 0.060, 0.020, 0.0155, iris='#d8b868', ring='#b06a4a')
    return f


def platy(f):
    """米奇鱼：橙红身 + 尾柄处「米奇鼠」黑斑（一个大圆 + 下方两侧两个小圆）。"""
    b = body(f)
    f.fill('#ea8c58')
    f.grad_u('#f2a470', '#d86838', 0.15, 0.72)
    f._mix(f.h_range(0.02, 0.30, 0.03), '#cc5c30', 0.40)
    f._mix(f.h_range(-0.16, -0.045, 0.025), '#fad4b4', 0.60)
    f.circle(0.748, 0.016, 0.029, '#22202a', soft=0.008)
    f.circle(0.775, -0.040, 0.017, '#22202a', soft=0.006)
    f.circle(0.722, -0.040, 0.017, '#22202a', soft=0.006)
    for m in (f.fin_mask('dorsal'), f.u_range(0.892, 1.0, 0.006)):
        f._mix(np.ones(f.n), '#ee9668', only=m)
    f._mix(np.ones(f.n), '#ea8c58', only=f.fin_mask('anal'))
    eyes(f, 0.060, 0.020, 0.0150, iris='#c8b060', ring='#b07050')
    return f


# ================================================================ 其他
def clownloach(f):
    """三间鼠：橙底 + 三道黑「竖」带（眼、背鳍下、尾柄）+ 红鳍。
    用户指出原来错成了横条纹 —— 竖带是这条鱼的辨识点。"""
    b = body(f)
    f.fill('#e8a03c')
    f.grad_u('#f0b04c', '#d08028', 0.15, 0.74)
    f._mix(f.h_range(0.02, 0.30, 0.03), '#cd8524', 0.35)
    f._mix(f.h_range(-0.20, -0.05, 0.03), '#f6d090', 0.55)
    for u0, u1 in ((0.026, 0.078), (0.352, 0.442), (0.716, 0.798)):
        f.band(u0, u1, '#26242a', soft=0.013, h0=-0.22, h1=0.32)
    for m, c in ((f.fin_mask('dorsal'), '#2a2830'), (f.fin_mask('anal'), '#e05028'),
                 (f.u_range(0.892, 1.0, 0.006), '#e05028')):
        f._mix(np.ones(f.n), c, only=m)
    f._mix(ss(0.92, 0.97, f.u) * 0.40, '#f07850', only=f.u_range(0.892, 1.0, 0.006))
    eyes(f, 0.046, 0.022, 0.0155, iris='#d8b050', ring='#b07830')
    return f


def denison(f):
    """一眉道人：银身 + 一条黑纵线（从头后贯穿到尾鳍）+ 眼上红眉 + 尾鳍黄黑边。
    用户指出：缺中间黑线，嘴偏大。"""
    b = body(f)
    caudal = f.u_range(0.892, 1.0, 0.006)
    f.fill('#e6ecea')
    f.grad_u('#f2f6f4', '#d0dad8', 0.15, 0.88)
    f._mix(f.h_range(0.02, 0.30, 0.03), '#b4c0bc', 0.35)
    f._mix(f.h_range(-0.16, -0.045, 0.025), '#f8fbf8', 0.80)
    f.scale_glimmer(0.18, 0.84, 0.060, '#ffffff', alpha=0.20)
    # 用绝对高度画（把 h 临时换成 h_abs）：按相对脊线的 h 画，线会跟着脊线的
    # 弓度一起弯，渲出来是条波浪 —— 用户要的是「中间那根黑线」，得是直的。
    if hasattr(f, 'h_abs'):
        _h = f.h
        f.h = f.h_abs
        f.band(0.110, 0.988, '#232228', soft=0.006, h0=-0.062, h1=-0.034, only=None)
        f.band(0.118, 0.982, '#131218', soft=0.005, h0=-0.058, h1=-0.039, alpha=0.80)
        f.h = _h
    else:
        f.band(0.110, 0.988, '#232228', soft=0.007, h0=-0.006, h1=0.022)
        f.band(0.118, 0.982, '#131218', soft=0.0055, h0=0.000, h1=0.016, alpha=0.80)
    f.band(0.036, 0.136, '#d82c22', soft=0.009, h0=0.028, h1=0.060)
    f._mix(np.ones(f.n), '#e9efe9', only=caudal)
    f._mix(ss(0.018, 0.070, np.abs(f.h)), '#232228', 0.85, only=caudal)
    f._mix(ss(0.925, 0.968, f.u) * (1 - ss(0.070, 0.125, np.abs(f.h))), '#e8c850',
           0.55, only=caudal)
    f._mix(np.ones(f.n), '#dfe6e2', only=f.fin_mask('dorsal'))
    f._mix(ss(0.10, 0.19, f.h), '#d8402a', 0.50, only=f.fin_mask('dorsal'))
    eyes(f, 0.056, 0.020, 0.0145, iris='#c0b468', ring='#a0aca8')
    return f


def pearlgourami(f):
    """珍珠马甲：银褐底 + 全身密布珍珠白点 + 一条从嘴到尾的细黑线。
    点要密到像撒了珍珠 —— 稀稀拉拉几个就不是这条鱼了。"""
    b = body(f)
    f.fill('#b8a888')
    f.grad_u('#c8b898', '#9a8a70', 0.22, 0.82)
    f._mix(f.h_range(0.02, 0.30, 0.03), '#8a7a62', 0.42)
    f._mix(f.h_range(-0.20, -0.05, 0.03), '#d8ccb0', 0.50)
    f.spots(230, 0.0062, '#f2ecde', seed=61, u0=0.04, u1=0.92, h0=-0.15, h1=0.17,
            soft=0.0042, alpha=0.92, jitter=0.45)
    f.spots(110, 0.0050, '#fffdf6', seed=62, u0=0.08, u1=0.88, h0=-0.07, h1=0.10,
            soft=0.0035, alpha=0.85, jitter=0.45)
    f.band(0.014, 0.905, '#2a2620', soft=0.0045, h0=-0.004, h1=0.010, alpha=0.80)
    for m in (f.fin_mask('dorsal'), f.fin_mask('anal'), f.u_range(0.892, 1.0, 0.006)):
        f._mix(np.ones(f.n), '#c8bca4', only=m)
        f.spots(44, 0.008, '#f2ecde', seed=63, u0=0.20, u1=1.0, h0=-0.38, h1=0.38,
                soft=0.0045, alpha=0.55)
    f._mix(ss(-0.09, -0.24, f.h), '#c86a3c', 0.55, only=f.fin_mask('anal'))
    eyes(f, 0.058, 0.020, 0.0155, iris='#c8a858', ring='#a08050')
    return f


def rummynose(f):
    """红鼻剪刀：银身 + 鲜红鼻头 + 尾鳍黑白剪刀纹 + 体侧细线。体型靠 shape_slim 收。"""
    b = body(f)
    caudal = f.u_range(0.892, 1.0, 0.006)
    f.fill('#eaeef0')
    f.grad_u('#f4f8f8', '#d0d8d6', 0.15, 0.88)
    f._mix(f.h_range(0.02, 0.30, 0.03), '#c4ccc8', 0.28)
    f._mix(f.h_range(-0.16, -0.045, 0.025), '#fbfdfa', 0.80)
    f.scale_glimmer(0.18, 0.84, 0.060, '#ffffff', alpha=0.22)
    f.band(0.000, 0.072, '#e42820', soft=0.011, h0=-0.055, h1=0.070)
    f.band(0.000, 0.052, '#f44038', soft=0.009, h0=-0.038, h1=0.052, alpha=0.80)
    f.band(0.120, 0.885, '#a8b4b0', soft=0.010, h0=-0.006, h1=0.012, alpha=0.45)
    f._mix(np.ones(f.n), '#e5ebed', only=caudal)
    f._mix(ss(0.910, 0.950, f.u) * ss(0.018, 0.070, np.abs(f.h)), '#232228', 0.90, only=caudal)
    f._mix(ss(0.955, 0.992, f.u) * ss(0.018, 0.070, np.abs(f.h)), '#fbfbf7', 0.92, only=caudal)
    f._mix(np.ones(f.n), '#e2e9eb', only=f.fin_mask('dorsal'))
    f._mix(np.ones(f.n), '#e6ecee', only=f.fin_mask('anal'))
    eyes(f, 0.056, 0.022, 0.0145, iris='#c8b460', ring='#a8b0ae')
    return f


def redtail(f):
    """红尾黑鲨：通体墨黑（腹部同样是黑）+ 鲜红尾鳍。
    用户指出：肚子不能是浅色；鳃部不该有鲨鱼鳃裂（删贴图后自动消失）。"""
    b = body(f)
    caudal = f.u_range(0.892, 1.0, 0.006)
    f.fill('#27252d')
    f.grad_u('#302e38', '#1b1921', 0.20, 0.88)
    f._mix(f.h_range(0.02, 0.30, 0.03), '#3c3a48', 0.26)
    f._mix(f.h_range(-0.20, -0.05, 0.03), '#2c2a34', 0.18)
    f.scale_glimmer(0.18, 0.84, 0.062, '#48465a', alpha=0.30)
    # 红尾黑鲨的尾鳍是深叉形，中间凹到 u≈0.90，用 0.892 只有叶尖变红。
    # 单独往前放到 0.845，整片尾鳍（含中央）都染红。
    f._mix(np.ones(f.n), '#da2a20', only=f.u_range(0.845, 1.0, 0.006))
    f._mix(ss(0.955, 1.0, f.u), '#ec3c26', 0.55, only=caudal)
    f._mix(np.ones(f.n), '#2a2832', only=f.fin_mask('dorsal'))
    f._mix(np.ones(f.n), '#2a2832', only=f.fin_mask('anal'))
    eyes(f, 0.056, 0.024, 0.0145, iris='#7a6a52', ring='#3a3846')
    return f


def congo(f):
    """刚果灯：蓝紫金属身 + 高背鳍（后端拖丝）+ 尾鳍中央延长。"""
    b = body(f)
    f.fill('#a8bce0')
    f.grad_u('#c4d0ec', '#7a8cc8', 0.15, 0.78)
    f._mix(f.h_range(0.02, 0.30, 0.03), '#5a6ab0', 0.45)
    f._mix(f.h_range(-0.18, -0.05, 0.03), '#e2e6f2', 0.60)
    f.band(0.150, 0.830, '#7a8ae0', soft=0.028, h0=-0.05, h1=0.05, alpha=0.42)
    f.band(0.250, 0.720, '#b098e8', soft=0.024, h0=-0.025, h1=0.035, alpha=0.32)
    for m in (f.fin_mask('dorsal'), f.fin_mask('anal'), f.u_range(0.892, 1.0, 0.006)):
        f._mix(np.ones(f.n), '#c9d3e9', only=m)
        f._mix(ss(0.10, 0.34, f.h) * 0.32, '#8a90d0', only=m)
    f._mix(ss(-0.02, 0.10, f.h) * 0.28, '#e8a05a', only=f.fin_mask('dorsal'))
    f.grain(0.05)
    eyes(f, 0.056, 0.022, 0.0150, iris='#b0a070', ring='#8a98bc')
    return f


def kuhli(f):
    """蛇仔鱼：黄褐底 + 6 道黑褐宽横带。身体细长靠 shape_eel，这里保证条纹数与方向。"""
    b = body(f)
    f.fill('#e0b878')
    f.grad_u('#eac890', '#c89658', 0.15, 0.88)
    f._mix(f.h_range(0.02, 0.30, 0.03), '#c09858', 0.30)
    f._mix(f.h_range(-0.16, -0.045, 0.025), '#f2ddb2', 0.50)
    for u0 in (0.070, 0.200, 0.330, 0.460, 0.590, 0.720):
        f.band(u0, u0 + 0.060, '#3a2a20', soft=0.011, h0=-0.22, h1=0.22)
        f.band(u0 + 0.006, u0 + 0.054, '#231913', soft=0.009, h0=-0.20, h1=0.20,
               alpha=0.85)
    f._mix(np.ones(f.n), '#e8c890', only=f.u_range(0.892, 1.0, 0.006), alpha=0.45)
    eyes(f, 0.046, 0.018, 0.0125, iris='#3a3028', ring='#c0a070')
    return f


def kribensis(f):
    """红肚凤凰：橄榄灰身 + 紫红腹 + 背鳍黑边/黑斑（用户要求背鳍带黑）+ 圆尾。"""
    b = body(f)
    dorsal, anal, caudal = f.fin_mask('dorsal'), f.fin_mask('anal'), f.u_range(0.892, 1.0, 0.006)
    f.fill('#a8a488')
    f.grad_u('#b8b498', '#8a8870', 0.15, 0.82)
    f._mix(f.h_range(0.02, 0.30, 0.03), '#7a7860', 0.42)
    f._mix(f.h_range(-0.22, -0.02, 0.03), '#a8304c', 0.85)
    f.band(0.120, 0.880, '#4a4838', soft=0.011, h0=-0.008, h1=0.016, alpha=0.45)
    f._mix(np.ones(f.n), '#c2aab2', only=dorsal)
    f._mix(ss(0.115, 0.24, f.h), '#26222c', 0.88, only=dorsal)
    f.spots(12, 0.011, '#2a2630', seed=71, u0=0.34, u1=0.52, h0=0.10, h1=0.22, alpha=0.7)
    f._mix(np.ones(f.n), '#b49298', only=anal)
    f._mix(np.ones(f.n), '#c2b6a2', only=caudal)
    eyes(f, 0.056, 0.020, 0.0155, iris='#a89050', ring='#8a8870')
    return f


def chili(f):
    """樱桃灯：通体深红（樱桃红），体侧一条深色纵线，几乎不留白。
    用户指出白色太多 —— 红要压到底。"""
    b = body(f)
    f.fill('#c22820')
    f.grad_u('#d83428', '#9c1a16', 0.10, 0.88)
    f._mix(f.h_range(0.02, 0.30, 0.03), '#7a1612', 0.45)
    f._mix(f.h_range(-0.20, -0.06, 0.03), '#d84430', 0.35)
    f.band(0.120, 0.895, '#381210', soft=0.011, h0=-0.012, h1=0.014, alpha=0.85)
    for m in (f.fin_mask('dorsal'), f.fin_mask('anal'), f.u_range(0.892, 1.0, 0.006)):
        f._mix(np.ones(f.n), '#d23028', only=m, alpha=0.92)
    f._mix(ss(0.005, 0.10, np.abs(f.h)) * 0.38, '#f47868', only=f.u_range(0.892, 1.0, 0.006))
    eyes(f, 0.056, 0.020, 0.0145, iris='#c8a050', ring='#a04030')
    return f


def blueeye(f):
    """蓝眼燕子：银蓝半透明身（不能是白）+ 亮蓝眼 + 橙黄鳍，体型修长。

    之前给的身体色是 #dbe6ea（几乎白），在缸里的深水背景下就是一条白鱼，
    完全没有「蓝」。这里把底色压成浅蓝灰，背部再压一层青蓝。"""
    b = body(f)
    f.fill('#bcd4e0')
    f.grad_u('#cfe0ea', '#8fb0c6', 0.15, 0.88)
    f._mix(f.h_range(0.02, 0.30, 0.03), '#6a8ea8', 0.55)
    f._mix(f.h_range(-0.16, -0.045, 0.025), '#e4f0f4', 0.65)
    # 体侧一道亮银蓝反光
    f.band(0.110, 0.880, '#a8d4e8', soft=0.016, h0=-0.020, h1=0.030, alpha=0.55)
    f.band(0.150, 0.860, '#d8ecf6', soft=0.010, h0=-0.004, h1=0.016, alpha=0.45)
    f.scale_glimmer(0.18, 0.82, 0.060, '#ffffff', alpha=0.18)
    for m in (f.fin_mask('dorsal'), f.fin_mask('anal'), f.u_range(0.892, 1.0, 0.006)):
        f._mix(np.ones(f.n), '#f0b84a', only=m, alpha=0.95)
        f._mix(ss(0.88, 1.0, f.u) * 0.30, '#f8dc90', only=m)
    eyes(f, 0.056, 0.022, 0.0175, iris='#2aa8e0', ring='#d2e4ec', pupil='#0d2a3a')
    return f


def glasscat(f):
    """玻璃猫鱼：半透明银白身 + 隐约脊柱暗影 + 长触须。修长靠 shape_eel。"""
    b = body(f)
    f.fill('#e2ecf2')
    f.grad_u('#eef4f8', '#c8d8e2', 0.15, 0.88)
    f._mix(f.h_range(0.02, 0.30, 0.03), '#b4c8d4', 0.26)
    f._mix(f.h_range(-0.14, -0.04, 0.025), '#f9fcfd', 0.70)
    f.band(0.150, 0.885, '#8a9aa8', soft=0.012, h0=-0.006, h1=0.008, alpha=0.40)
    f.ellipse(0.420, -0.018, 0.095, 0.030, '#a8b8c4', soft=0.028, alpha=0.26)
    for m in (f.fin_mask('dorsal'), f.fin_mask('anal'), f.u_range(0.892, 1.0, 0.006)):
        f._mix(np.ones(f.n), '#eaf2f6', only=m, alpha=0.55)
    eyes(f, 0.048, 0.022, 0.0145, iris='#c8c0a8', ring='#c0d0d8')
    return f


def harlequin(f):
    """三角灯：橙红身 + 体侧黑色三角斑 + 尾柄黑点。"""
    b = body(f)
    f.fill('#e8803c')
    f.grad_u('#f29c58', '#d06028', 0.15, 0.82)
    f._mix(f.h_range(0.02, 0.30, 0.03), '#c25a30', 0.35)
    f._mix(f.h_range(-0.18, -0.05, 0.03), '#f9caa4', 0.55)
    for i in range(24):
        t = i / 23.0
        u0 = 0.172 + t * 0.288
        f.band(u0, u0 + 0.020, '#22202a', soft=0.011,
               h0=-0.052 - t * 0.018, h1=0.042 + t * 0.072, alpha=0.92)
    f.circle(0.756, 0.000, 0.028, '#22202a', soft=0.009)
    for m in (f.fin_mask('dorsal'), f.fin_mask('anal'), f.u_range(0.892, 1.0, 0.006)):
        f._mix(np.ones(f.n), '#f0a878', only=m, alpha=0.55)
    f._mix(ss(0.92, 1.0, f.u) * 0.35, '#e87048', only=f.u_range(0.892, 1.0, 0.006))
    eyes(f, 0.056, 0.020, 0.0145, iris='#c8a858', ring='#c07a50')
    return f


# ---------------------------------------------------------------- 注册表
SKINS = {
    'guppy': guppy,
    'guppy_snake': guppy_snake,
    'guppy_blue': guppy_blue,
    'cory': cory_panda,
    'cory_albino': cory_albino,
    'cory_pepper': cory_pepper,
    'julii': julii,
    'bronzecory': bronzecory,
    'cardinal': cardinal,
    'neon': neon,
    'whitecloud': whitecloud,
    'blacktetra': blacktetra,
    'tigerbarb': tigerbarb,
    'molly': molly,
    'swordtail': swordtail,
    'platy': platy,
    'clownloach': clownloach,
    'denison': denison,
    'pearlgourami': pearlgourami,
    'rummynose': rummynose,
    'redtail': redtail,
    'congo': congo,
    'kuhli': kuhli,
    'kribensis': kribensis,
    'chili': chili,
    'blueeye': blueeye,
    'glasscat': glasscat,
    'harlequin': harlequin,
}

# key: (源 glb, 目标 glb, 几何预设)
TARGETS = {
    'guppy': ('guppy_rigged.glb', 'guppy_rigged.glb', 'guppy'),
    'guppy_snake': ('guppy_rigged.glb', 'guppy_snake_rigged.glb', 'guppy'),
    'cory': ('cory_rigged.glb', 'cory_rigged.glb', 'cory'),
    'cory_albino': ('cory_rigged.glb', 'cory_albino_rigged.glb', 'cory'),
    'cory_pepper': ('cory_rigged.glb', 'cory_pepper_rigged.glb', 'cory'),
    'julii': ('julii_rigged.glb', 'julii_rigged.glb', 'cory'),
    'bronzecory': ('bronzecory_rigged.glb', 'bronzecory_rigged.glb', 'cory'),
    'cardinal': ('cardinal_rigged.glb', 'cardinal_rigged.glb', 'slim'),
    'neon': ('neon_rigged.glb', 'neon_rigged.glb', 'slim'),
    'whitecloud': ('whitecloud_rigged.glb', 'whitecloud_rigged.glb', 'smallmouth'),
    'blacktetra': ('blacktetra_rigged.glb', 'blacktetra_rigged.glb', 'slim'),
    'tigerbarb': ('tigerbarb_rigged.glb', 'tigerbarb_rigged.glb', 'tiger'),
    'molly': ('molly_rigged.glb', 'molly_rigged.glb', 'molly'),
    'swordtail': ('swordtail_rigged.glb', 'swordtail_rigged.glb', 'sword'),
    'platy': ('platy_rigged.glb', 'platy_rigged.glb', None),
    'clownloach': ('clownloach_rigged.glb', 'clownloach_rigged.glb', None),
    'denison': ('denison_rigged.glb', 'denison_rigged.glb', 'denison'),
    'pearlgourami': ('pearlgourami_rigged.glb', 'pearlgourami_rigged.glb', None),
    'rummynose': ('rummynose_rigged.glb', 'rummynose_rigged.glb', 'slim'),
    'redtail': ('redtail_rigged.glb', 'redtail_rigged.glb', None),
    'congo': ('congo_rigged.glb', 'congo_rigged.glb', 'congo'),
    'kuhli': ('kuhli_rigged.glb', 'kuhli_rigged.glb', 'eel'),
    'kribensis': ('kribensis_rigged.glb', 'kribensis_rigged.glb', None),
    'chili': ('chili_rigged.glb', 'chili_rigged.glb', 'slim'),
    'blueeye': ('blueeye_rigged.glb', 'blueeye_rigged.glb', 'blueeye'),
    'glasscat': ('glasscat_rigged.glb', 'glasscat_rigged.glb', 'glass'),
    'harlequin': ('harlequin_rigged.glb', 'harlequin_rigged.glb', None),
}
