"""批量重做生物模型：几何微调 + 侧视投影贴图重绘，一次跑完再渲缩略图。

用法:
  python tools/retouch_fish.py --list
  python tools/retouch_fish.py cory cory_albino cardinal      # 只做这几个
  python tools/retouch_fish.py --all

每个 key 的源模型 / 目标文件 / 几何预设写在 fish_skins.TARGETS 里。

流程：原件 → 几何变形（shape_fish）→ 重投影 UV + 画贴图（skin_texture）→ 写回 GLB。
原件安全：首次修改前自动备份到 models/_bak/retouch_<日期>/，之后**每次都从备份出发**，
所以反复调花纹不会叠加（早期版本从磁盘上的当前文件出发，第二次跑就把脏数据当原件了）。
"""
import os
import shutil
import sys
import time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(ROOT, 'tools'))

import fish_skins as K  # noqa: E402
import shape_fish as S  # noqa: E402
import skin_texture as T  # noqa: E402

MODELS = os.path.join(ROOT, 'models')
# 备份目录**不能用日期**：跨天再跑时 backup() 会把「昨天的产物」当成原件复制一份，
# 之后每次都从脏数据出发 —— 反复 slim 会把鱼身越压越扁，表现成背鳍一片毛刺。
# 固定一个目录，只备份一次，永远从真原件出发。
BAK = os.path.join(MODELS, '_bak', 'retouch_origin')


# ---------------------------------------------------------------- 几何预设
def shape_none(m):
    return m


def shape_slim(m):
    """整体修长：体高压到 0.86，头部稍微再收一点"""
    m.slim(0.86, 0.10, 0.88)
    return m


def shape_guppy(m):
    """孔雀鱼：尾鳍是卖点。向外推 1.85 倍、上下张开 1.5 倍，尾柄处渐变。"""
    # kx 别超过 1.35：尾段一拉长，总 span 变大，归一化后整条鱼被压细，
    # 看上去像根草。尾鳍变大的观感主要来自上下张开（ky）。
    m.tail_flare(0.868, k=1.42, soft=0.03)
    m.slim(0.97, 0.12, 0.82)
    return m


def shape_smallmouth(m):
    """白云金丝：吻部收窄（原模型嘴太钝）"""
    m.head_taper(0.72, 0.0, 0.15)
    m.slim(0.92, 0.12, 0.85)
    return m


def shape_tiger(m):
    """虎皮鱼：体型略扁。

    背鳍长度不在这里改 —— fin_trim 会按 y 缩放鳍顶点，但法线不会跟，
    渲出来背鳍边缘一圈发绿的毛刺。鳍形统一交给渲染层的 finMul（按鳍骨缩放，
    骨骼带着权重走，不会撕），见 species.js 的 vFins。"""
    m.slim(0.94, 0.10, 0.85)
    return m


def shape_molly(m):
    """黑玛丽：明显修长（原模型太圆胖）"""
    m.slim(0.76, 0.06, 0.92)
    return m


def shape_sword(m):
    """红箭鱼：尾鳍下叶拉成长剑"""
    # 红箭的「剑」在 AI 模型上是片薄鳍，单独拉下叶会变成一根细丝；
    # 改成整片尾鳍等比放大，看上去是「尾鳍特别长」，观感更接近实物。
    m.tail_flare(0.885, k=1.52, soft=0.025)
    m.slim(0.96, 0.12, 0.86)
    return m


def shape_denison(m):
    """一眉道人：嘴收小一点，体型略修长"""
    m.head_taper(0.80, 0.0, 0.14)
    m.slim(0.92, 0.12, 0.88)
    return m


def shape_congo(m):
    """刚果灯：体型略加深（背鳍高度交给渲染层 finMul）"""
    return m


def shape_eel(m):
    """蛇仔鱼：压细 + 尾段略拉长。"""
    m.slim(0.70, 0.02, 0.98)
    m.tail_flare(0.82, k=1.10, soft=0.06)
    return m


def shape_glass(m):
    """玻璃猫：只压一点点。压到 0.7 时体高只剩几个像素，贴图轮廓会碎成几段
    （渲染出来是一堆白线），所以这里保守处理。"""
    m.slim(0.86, 0.05, 0.95)
    return m


def shape_blueeye(m):
    """蓝眼燕子：修长 + 尾鳍深叉"""
    m.slim(0.84, 0.10, 0.88)
    m.tail_flare(0.885, k=1.22, soft=0.04)
    return m


def shape_cory(m):
    """鼠鱼：保持矮胖底栖体型（背鳍高度同样交给 finMul）"""
    return m


PRESETS = {
    None: shape_none,
    'slim': shape_slim,
    'guppy': shape_guppy,
    'smallmouth': shape_smallmouth,
    'tiger': shape_tiger,
    'molly': shape_molly,
    'sword': shape_sword,
    'denison': shape_denison,
    'congo': shape_congo,
    'eel': shape_eel,
    'glass': shape_glass,
    'blueeye': shape_blueeye,
    'cory': shape_cory,
}


def backup(name):
    """把磁盘上的原件备份一次。只备份真正的原件：派生文件（cory_albino 这种）
    第一次不存在，那时不要把自己的产物写进备份目录。"""
    os.makedirs(BAK, exist_ok=True)
    src = os.path.join(MODELS, name)
    dst = os.path.join(BAK, name)
    if os.path.exists(src) and not os.path.exists(dst):
        shutil.copy2(src, dst)
        return True
    return False


def original(name):
    bak = os.path.join(BAK, name)
    return bak if os.path.exists(bak) else os.path.join(MODELS, name)


def run(key, verbose=True):
    if key not in K.TARGETS:
        raise SystemExit('未知品种 key: %s' % key)
    if key not in K.SKINS:
        raise SystemExit('没有 %s 的花纹规则' % key)
    src_name, dst_name, preset = K.TARGETS[key]
    if not os.path.exists(original(src_name)):
        raise SystemExit('源模型不存在: ' + original(src_name))

    backup(src_name)
    src = original(src_name)
    dst = os.path.join(MODELS, dst_name)

    t0 = time.time()
    m = S.load(src)
    PRESETS[preset](m)
    m.recompute()
    m.write_positions()          # UV 投影和贴图都基于新位置，必须同步
    m.rescale_normals()

    # 用变形后的几何做投影：Skin 只取轮廓/分组，颜色从白纸开始重画
    skin = T.Skin(m)
    K.SKINS[key](skin)
    skin.shade(0.20 if key in ('molly', 'redtail') else 0.28,
               0.14 if key in ('molly', 'redtail') else 0.20)
    # 鳍条：所有鳍统一加，深色鳍用浅线、浅色鳍用深线
    dark_fin = key in ('molly', 'redtail')
    K.fin_rays(skin, '#8a90a8' if dark_fin else '#1a1820',
               alpha=0.20 if dark_fin else 0.14, n=34)
    # 表面颗粒：深色鱼少加一点，否则会显出脏斑点
    skin.grain(0.030 if key in ('molly', 'redtail', 'glasscat') else 0.048)
    skin.save(dst)

    if verbose:
        print('%-14s %5.1fs  %s → %s  (%.2f MB)' % (
            key, time.time() - t0, src_name, dst_name,
            os.path.getsize(dst) / 1048576))
    return dst


def main():
    args = [a for a in sys.argv[1:] if not a.startswith('--')]
    if '--list' in sys.argv or (not args and '--all' not in sys.argv):
        print('可用 key（%d 个）:' % len(K.TARGETS))
        for k in sorted(K.TARGETS):
            s, d, p = K.TARGETS[k]
            print('  %-14s %-30s preset=%s' % (k, d, p))
        print('\n用法: python tools/retouch_fish.py <key...> | --all')
        return
    keys = sorted(K.TARGETS) if '--all' in sys.argv else args
    ok, fail = [], []
    for k in keys:
        try:
            run(k)
            ok.append(k)
        except SystemExit as e:
            print('✗ %-14s %s' % (k, e))
            fail.append(k)
        except Exception as e:
            import traceback
            traceback.print_exc()
            print('✗ %-14s %s: %s' % (k, type(e).__name__, e))
            fail.append(k)
    print('\n完成 %d 个%s' % (len(ok), ('，失败 ' + ', '.join(fail)) if fail else ''))


if __name__ == '__main__':
    main()
