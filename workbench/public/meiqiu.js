/**
 * 煤球怪（值班）：趴在首页输入框、报告框的右上沿，姿势就是工作台现在的状态。真页面和定稿页共用这一份。
 *
 * 形象是定稿那只像素煤球怪：轮廓、26 格的大方格（一格 4 像素）、配色、斜切亮面、竖条黄眼都没动，待机时逐像素一致；
 * 只多了两只圆手和更多眼神。压扁、拉长、歪头是先变形再落到格子上，始终是完整的方格。
 *
 * 读法：左边电脑亮几盏灯 = 几件在做；右手牌子 = 几件等你定，没看过的报告也举在右手；头顶月亮 = 夜班在跑；
 *       身子瘫下去 = 额度快没了（没别的事时照常做小动作和彩蛋，爬起来做完再瘫回去）；眼睛灭了、插头掉在框沿 = T3 没在运行。牌子、报告、电脑都能点。
 * 没事的时候（大多数时候）：在首页隔半分钟左右慢慢做个小动作，冒桃心、笑、招手、哼歌……。
 * 没事时的彩蛋，同一时间只出一个：隔几分钟变成一颗蛋、说要进化、变成大耳朵怪，三样轮着来；隔几分钟有三只小的出来溜一圈，头上各顶一家的颜色。
 * 有活时的彩蛋：几条线同时做的工作流、夜班在跑时，会冒出几只小的搬方块。
 *
 * 用法：const duty = MeiqiuDuty({ page, status, litter, open, draft, say })
 *   page()    现在是哪一页；只有 home、report 出来，别的页不画
 *   status()  { ready, run, wait, host, low, online, fresh }：ready 为 false 是还没读到真实状态，low 是空或一句话，fresh 是空、'ok' 或 'fail'
 *   litter()  空，或 { n, busy, text }：几只、在不在搬、鼠标指上去说什么
 *   touched() 点在它身上了：页面的点击被它接走，开着的弹层要自己关
 *   open(k)   点了牌子 wait、报告 report、电脑 run
 *   draft()   输入框正在写、里面有字
 *   say(做了什么, 为什么)  只有预览页用
 * 然后 duty.event('focus' | 'type' | 'clear' | 'empty' | 'pick' | 'submit' | 'done' | 'fail' | 'decided')
 */
(() => {
  if (window.MeiqiuDuty) return;
  const PX = 4, COLS = 56, ROWS = 50, CX = 28, GY = 38;            // 画布格数；CX 身体中线，GY 框沿所在行
  const U = 0.75;                                                  // 动作表里一档是 3 像素，换成格
  const UNIT = 200 / 26, BOTTOM = 22;                              // 原图一格 = 200/26 单位；身体占第 4～21 行
  const BODY = new Path2D('M100 47.2C110.2 47.2 117.2 50.4 122.4 49.4C129.6 47.9 136.4 33.1 147.2 33.1C159.4 33.1 163.8 48.2 164.6 74.6C164.9 82.8 180 95.8 180 118C180 145.6 158 167.2 100 167.2C42 167.2 20 145.6 20 118C20 95.8 35.1 82.8 35.4 74.6C36.2 48.2 40.6 33.1 52.8 33.1C63.6 33.1 70.4 47.9 77.6 49.4C82.8 50.4 89.8 47.2 100 47.2Z');
  const C = {
    hi: '#3a404b', body: '#1f232b', deep: '#121419', rim: '#0a0b0e', eye: '#ffd966', eyeHi: '#fff4c8', off: '#7d8491',
    indigo: '#5856d6', indigoL: '#8583e8', indigoD: '#403ea8', slate: '#56698f', slateL: '#8296bb', slateD: '#3e4d6b', amber: '#e8930c', amberD: '#b56f00',
    grey: '#aeaeb2', greyL: '#d6d6db', greyD: '#7c7c84', paper: '#ffffff', ink: '#1d1d1f',
    pink: '#ee6f82', pinkD: '#c94f64', pinkL: '#f9b6c0',                // 桃心和红晕只有煤球怪自己用，不拿去表示状态
  };
  const probe = document.createElement('canvas').getContext('2d');
  const RM = matchMedia('(prefers-reduced-motion: reduce)');
  const still = () => RM.matches;
  const rnd = (a, b) => a + Math.random() * (b - a), pick = l => l[Math.floor(Math.random() * l.length)], clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  // 按段取值：[[毫秒, 值], …]，走完停在最后的值
  const at = (t, l) => { for (const [ms, v] of l) { if (t < ms) return v; t -= ms; } return l.at(-1)[1]; };
  const flip = (t, ms) => Math.floor(t / ms) % 2;

  /* ───── 道具：格子和身体一样大 ───── */

  const art = (w, h, draw) => {
    const m = Array.from({ length: h }, () => Array(w).fill('.'));
    draw((c, x, y, ww = 1, hh = 1) => { for (let j = y; j < y + hh; j += 1) for (let i = x; i < x + ww; i += 1) if (m[j]?.[i] !== undefined) m[j][i] = c; });
    return m.map(l => l.join(''));
  };
  const DIGITS = ['### #.# #.# #.# ###', '.#. ##. .#. .#. ###', '### ..# ### #.. ###', '### ..# .## ..# ###', '#.# #.# ### ..# ..#', '### #.. ### ..# ###', '### #.. ### #.# ###', '### ..# ..# .#. .#.', '### #.# ### #.# ###', '### #.# ### ..# ###'].map(s => s.split(' '));
  const PLUS = ['...', '.#.', '###', '.#.', '...'];
  const BADGE = {
    listening: ['11111', '12121', '12121', '12221', '11111'],
    curious: ['11111', '12221', '11121', '11211', '11111', '11211', '11111'],
    happy: ['1111111', '1221221', '1222221', '1122211', '1112111', '1111111'],
  };
  const P = {
    // 头顶小徽章：定稿那只原来就有的
    badge: k => ({ cell: 1, x: 13 - BADGE[k][0].length, y: 16, pal: { 1: '#181b22', 2: C.eye }, map: BADGE[k] }),
    laptop: (n, lit) => ({ x: -30, y: 9, top: true, pal: { s: '#c3c3ca', h: '#e3e3e8', L: lit ? C.indigo : C.indigoL, b: '#85858e' }, map: art(11, 7, r => { r('s', 1, 0, 9, 6); r('h', 1, 0, 9, 1); [[5], [4, 6], [3, 5, 7]][Math.min(3, n) - 1].forEach(x => r('L', x, 3)); r('b', 0, 6, 11, 1); }) }),
    // 超过 9 件写 9+
    sign: (n, y) => ({ x: 12, y, pal: { a: C.amber, d: C.amberD, k: C.ink, s: C.greyD }, map: art(9, Math.round(y * U), r => { r('s', 4, 8, 1, 99); r('a', 1, 0, 7, 8); r('a', 0, 1, 9, 6); r('d', 1, 7, 7, 1); (n > 9 ? [[9, 1], [PLUS, 5]] : [[n, 3]]).forEach(([g, x]) => (Array.isArray(g) ? g : DIGITS[g]).forEach((l, j) => [...l].forEach((c, i) => c === '#' && r('k', x + i, 1 + j)))); }) }),
    paper: (ok, y) => ({ x: 14, y, pal: { g: '#9a9aa2', w: C.paper, i: ok ? C.indigo : C.amber, l: '#cfcfd5' }, map: ['ggggggg.', 'gwwwwwgg', 'gwiiwwwg', 'gwiiwwwg', 'gwwwwwwg', 'gwlllwwg', 'gwwwwwwg', 'gwllllwg', 'gggggggg'] }),
    moon: () => ({ x: -28, y: 24, pal: { m: '#8a8a93', l: '#b4b4bb' }, map: ['.mmm..', 'mml...', 'ml....', 'ml...m', 'mmllmm', '.mmmm.'] }),
    zzz(t) {
      const k = Math.floor(t / 500) % 4, z = ['zzzz', '..z.', '.z..', 'zzzz'];
      return [k > 0 && { x: -2, y: 22, pal: { z: C.greyD }, map: z }, k > 1 && { x: 6, y: 27, pal: { z: '#97979f' }, map: z }].filter(Boolean);
    },
    battery: on => ({ x: -7, y: 25, pal: { g: C.greyD, m: on ? C.amber : C.greyL, w: C.paper }, map: ['gggggggggg.', 'gmwwwwwwwgg', 'gmwwwwwwwgg', 'gggggggggg.'] }),
    plug: () => ({ x: -35, y: 5, top: true, pal: { g: C.greyD, l: '#a5a5ad', d: '#55555d' }, map: ['lldddg..........', '..dddgg...ggg...', 'lldddg.ggg...ggg', '..ddd...........'] }),
    // 小煤球搬的方块：颜色和过程页的两条分支一致
    block: ([a, h, d], y) => ({ x: -2, y, top: true, pal: { a, h, d }, map: ['hha', 'haa', 'aad'] }),
    heart: (x, y, big) => ({ x, y, pal: { p: C.pink, d: C.pinkD, l: C.pinkL }, map: big ? ['.pp.pp.', 'plppppp', 'ppppppp', '.ppppd.', '..ppd..', '...d...'] : ['p.p', 'ppp', '.p.'] }),
    note: (x, y) => ({ x, y, pal: { n: '#5f5f68' }, map: ['.nn', '.n.', '.n.', 'nn.', 'nn.'] }),
    star: (x, y) => ({ x, y, pal: { s: C.eye, d: '#e6b443' }, map: ['.s.', 'sss', '.d.'] }),
  };
  // 出来溜达的三只，头上各顶一家的记号，颜色是各家图标的原色
  const CREW = [
    { name: 'Claude', pal: { a: '#d97757' }, map: ['a.a', '.a.', 'a.a'] },
    { name: 'Codex', pal: { a: '#6b5cf5' }, map: ['.a.', 'aaa', 'aaa'] },
    { name: 'Antigravity', pal: { a: '#3b9ae8' }, map: ['.a.', 'aaa', 'a.a'] },
  ];
  const BLOCKS = [[C.indigo, C.indigoL, C.indigoD], [C.slate, C.slateL, C.slateD], [C.grey, '#cfcfd4', '#88888f']];

  /* ───── 变身：整只换成另一副样子。k 最外圈 ───── */

  // 蛋四种花色：b 底色、o 花纹、s 两侧暗面
  const EGGS = [
    { pal: { k: C.rim, b: '#ffad4d', o: '#1f4fa3', s: '#2c2163' }, map: [
      '.....kkkk.....', '...kkbbbbkk...', '..ksobbbbook..', '..koooobbook..', '.kbooooooobbk.', '.kbbbooooobbk.', 'ksbbbbbooobbsk', 'koobbbbbbbbbsk', 'kooooobbbbbosk',
      'ksoooooooooook', 'kbbbooooooobbk', 'kbbbbbbbbbbbbk', 'ksobbbbbbbbosk', 'ksoooobbbooosk', '.ksoooooooosk.', '..kkbbbbbbkk..', '....kkkkkk....'] },
    { pal: { k: C.rim, b: '#e3d7fb', o: '#3f37b5', s: '#a9a7ee' }, map: [
      '.....kkkk.....', '...kkboobkk...', '..ksbbobbbsk..', '..kbbbbbbbsk..', '.ksbboobbbosk.', '.kbbooobbbbok.', 'kobbooobbbbbsk', 'koobbbbbbbbbsk', 'koobbbbbboobbk',
      'kobbbbbbooobsk', 'ksbboobbboobsk', 'kbbooobbbbbbsk', 'kbbboobbbbbosk', 'ksbbbbbbbboosk', '.ksbbboobbbsk.', '..kksooobskk..', '....kkkkkk....'] },
    { pal: { k: C.rim, b: '#fbfdd0', o: '#4fce34', s: '#c3eda9' }, map: [
      '.....kkkk.....', '...kkbbookk...', '..ksbbbooosk..', '..koobbbobsk..', '.koooobbbbbsk.', '.ksoobbbbbbsk.', 'ksbbbbbbbbbbsk', 'ksbbbbbbooobsk', 'kbbbbbbooooosk',
      'koobbbbooooobk', 'kooobbbbooobsk', 'kooobbbbbbbbsk', 'koobbbbbbbbosk', 'ksbbbboobbbosk', '.ksbbooobbsk..', '..kksoobbskk..', '....kkkkkk....'] },
    { pal: { k: C.rim, b: '#fff5dc', o: '#9b6789', s: '#d3bac0' }, map: [
      '.....kkkk.....', '...kkobbbkk...', '..koobbbbbsk..', '..kobbbbbook..', '.ksbbbbbbooos.', '.ksbbbbbbbook.', 'ksbbbooobbbbsk', 'kbbboooobbbbsk', 'kbbboooobbbbsk',
      'ksbbbooobbbbbk', 'kobbbbbbbbbosk', 'koobbbbbbboook', 'koobbbbbbboosk', 'ksbbbboobbbbsk', '.ksbboooobbsk.', '..kksooobskk..', '....kkkkkk....'] },
  ];
  // 裂纹从左往右裂过去，裂到第几格
  const CRACK = [[1, 8], [2, 7], [3, 8], [4, 9], [5, 8], [6, 7], [7, 8], [8, 9], [9, 8], [10, 7], [11, 8], [12, 7]];
  const egg = (kind, lean = 0, crack = 0) => {
    const { pal, map } = EGGS[kind], m = map.map(r => [...r]);
    CRACK.slice(0, crack * 4).forEach(([x, y]) => { m[y][x] = 'k'; });
    return { pal, map: m.map(r => r.join('')), lean };
  };
  // 大耳朵怪照常浩给的 52 格像素图画：细节多，一格 2 像素（别的都是 4 像素），整只和煤球怪差不多大。
  // e 身子、i 耳朵里面、q 下巴和腮红、a 牙（每边三颗，从外到里 下、上、下）；眼睛单独画，左右看时整只眼睛挪一格
  const EARED = [
    'k..............................................k', 'kk.....kkkkkkk....................kkkkkkk.....kk', 'kek..kkeeeeeeekk................kkeeeeeeekk..kek',
    'keeekkekkkeeeeekk..............kkeeeeekkkekkeeek', 'keeekiiiiikeeeeeek............keeeeeekiiiiikeeek', 'keeekiiiiiikkkeeeek..........keeeekkkiiiiiikeeek',
    '.keekiiiik....kkeeekkkkkkkkkkeeekk....kiiiikeek.', '.keekiiiik......keekeeeeeeeekeek......kiiiikeek.', '..kekiiik......kkkeekeeeeeekeekkk......kiiikek..',
    '..kkeiikk....kkeeekeekeeeekeekeeekk....kkiiekk..', '....kkk.....keeeeeeeeeeeeeeeeeeeeeek.....kkk....', '...........keeeeeeeeeeeeeeeeeeeeeeeek...........',
    '..........kkeeeeeeeeeeeeeeeeeeeeeeeekk..........', '..........keeeeeeeeeeeeeeeeeeeeeeeeeek..........', '.........kkeeeeeeeeeeeeeeeeeeeeeeeeeekk.........',
    '.........keeeeeeeeeeeeeeeeeeeeeeeeeeeek.........', '........keeeeeeeeeeeeeeeeeeeeeeeeeeeeeek........', '........keeeeeeeeeeeeeeeeeeeeeeeeeeeeeek........',
    '.......keeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeek.......', '.......keeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeek.......', '......keeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeek......',
    '......keeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeek......', '......keeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeek......', '.....keeeeeeeeeeeeeeeeeeeeeeeeeekkekeeeeeek.....',
    '.....keeeeekeekeeeeeeeeeeeeeeeekaakakeeeeek.....', '......keeekakkakekeeeekkkkkeeeekkkkakeeeek......', '......keeekakeeekakkkkeeeeekkkkakeekeqeeek......',
    '.......keqekeeeeekeeeeeeeeeeeeekeeeeeeeek.......', '.......kkeeeeeeeeeeeeeeeeeeeeeeeeeeeeeqkk.......', '........kkeeeeeeeeeeeeeeeeeeeeeeeeeeqqkk........',
    '..........kkeeeeeeeeeeeeeeeeeeeeeeqqkk..........', '...........kkqqqqeeeeeeeeeeeeeeqqqqkk...........', '.............kkkqqqqqqqqqqqqqqqqkkk.............',
    '................kkkkkqqqqqqkkkkk................', '.....................kkkkkk.....................'];
  const EYES = [[10, ['...kkkk..', '..kwwddk.', 'kkdwwkdk.', '.kdrkkdk.', '.krrkkdkk', '..krrwrkk', '...kkkkkk']], [29, ['...kkkk..', '..kwdddk.', '.kwwdkdkk', '.kwwkkdk.', 'kkdkkwkk.', 'kkrrrrk..', 'kkkkkk...']]], SHUT = ['', '', '', '', '.kkkkkk.'];
  const eared = ({ look = 0, shut = false } = {}) => {
    const m = EARED.map(r => [...r]);
    EYES.forEach(([x, eye]) => (shut ? SHUT : eye).forEach((r, j) => [...r].forEach((c, i) => { if (c !== '.') m[15 + j][x + i + look] = c; })));
    return { pal: { k: C.rim, e: '#fbe2da', i: '#f8cbd0', q: '#f5a5ad', a: '#fdf3c4', w: C.paper, r: '#ee463d', d: '#5b2026' }, map: m.map(r => r.join('')), lean: 0, drop: 3, fine: 2 };
  };
  // 变身前后闪白几下：[换没换过去, 这一拍是不是白的]，一拍 110 毫秒
  const MORPH = [[0, 1], [0, 0], [0, 1], [1, 1], [0, 1], [1, 1], [1, 0], [1, 1]], MORPH_MS = 110 * MORPH.length;
  const morph = (t, from, to) => { const [k, white] = MORPH[Math.floor(t / 110)]; return { dy: 0, ...(k ? to : from), white: !!white }; };
  const CURL = { eye: 'shut', pawL: null, pawR: null };
  // 说要进化：先夸口，憋一下，再找台阶下
  const LINES = [['感觉……要进化了！', '……没憋出来'], ['攒够能量就进化', '还差亿点点'], ['等下一单干完，我就进化', '说话算话'], ['我要变身了，别眨眼！', '你眨眼了']];

  /* ───── 动作表：f(t) 给出这一刻的姿势；ms 是时长，没有的一直做；still 是关了动效时的定格 ───── */

  const UP = { pawL: { y: 9, x: -4 }, pawR: { y: 9, x: 4 } };
  // 额度快没了瘫着的样子
  const SLUMP = { sink: 2, dy: 0, sy: 0.66, sx: 1.14, earH: 0.5, eye: 'half' };
  const ACTS = {
    idle: { f: t => ({ dy: flip(t, 1300) }), still: {} },
    blink: { ms: 140, f: () => ({ eye: 'shut' }), still: {} },
    wink2: { ms: 480, f: t => ({ eye: at(t, [[130, 'shut'], [170, 'open'], [130, 'shut'], [50, 'open']]) }), still: {} },
    glanceL: { ms: 1500, f: () => ({ gx: -1 }), still: {} },
    twitch: { ms: 340, f: t => ({ ears: [0, at(t, [[85, -16], [85, 8], [85, -16], [85, 8]])] }), still: {} },
    enter: { ms: 1150, f: t => ({ sink: at(t, [[83, 27], [83, 23], [420, 20], [83, 15], [83, 10], [83, 6], [83, 7], [200, 8]]), eye: t < 740 ? 'open' : 'tall', gx: at(t, [[330, 0], [140, -1], [140, 1], [500, 0]]), ...(t < 670 ? { pawL: null, pawR: null } : {}) }), still: {} },
    duck: { ms: 420, f: t => ({ sink: at(t, [[83, 7], [83, 12], [83, 18], [83, 24], [90, 30]]), eye: t < 90 ? 'shut' : 'open', ...(t > 80 ? { pawL: null, pawR: null } : {}) }), still: {} },
    nod: { ms: 170, f: () => ({ dy: -1 }), still: {} },
    drum: { ms: 170, f: (t, o) => ({ gy: 1, gx: o.gx ?? -1, badge: 'listening', ...(o.n % 2 ? { pawL: { y: 2 } } : { pawR: { y: 2 } }) }), still: {} },
    hop: { ms: 580, f: t => ({ dy: at(t, [[83, -1], [83, 3], [166, 6], [83, 3], [83, -1], [82, 0]]), sy: at(t, [[83, 0.88], [330, 1.06], [83, 0.86], [84, 1]]), eye: 'happy', badge: 'happy' }), still: { eye: 'happy' } },
    cheer: { ms: 2100, f: t => ({ dy: at(t % 560, [[83, 0], [83, 3], [165, 5], [83, 3], [146, 0]]), eye: 'happy', pawL: { y: 9 + flip(t, 140) * 2, x: -4 }, pawR: { y: 9 + flip(t + 140, 140) * 2, x: 4 } }), still: { eye: 'happy', ...UP } },
    shake: { ms: 760, f: t => ({ dx: at(t, [[95, -2], [95, 2], [95, -2], [95, 2], [95, -1], [95, 1], [190, 0]]), eye: 'half', eyeR: 'open', badge: 'curious' }), still: { eye: 'half', eyeR: 'open' } },
    tilt: { ms: 1700, f: t => ({ lean: at(t, [[83, 2], [1400, 3], [217, 2]]), eyeR: 'half', badge: 'curious' }), still: { lean: 3, eyeR: 'half' } },
    purr: { f: t => ({ eye: 'content', dx: flip(t, 90), dy: 0, badge: 'happy' }), still: { eye: 'content' } },
    squash: { ms: 420, f: t => ({ sy: at(t, [[83, 0.72], [83, 0.8], [83, 1.1], [171, 1]]), sx: at(t, [[166, 1.16], [83, 0.95], [171, 1]]), eye: t < 250 ? 'squint' : 'open' }), still: { eye: 'squint' } },
    huff: { ms: 1500, f: t => ({ eye: 'mad', sx: t < 300 ? 1.1 : 1.04, dx: t < 500 ? flip(t, 83) : 0 }), still: { eye: 'mad' } },
    sulk: { ms: 2900, f: t => ({ sink: at(t, [[83, 11], [83, 16], [2300, 20], [83, 16], [83, 11], [268, 8]]), eye: t < 700 ? 'mad' : t < 2400 ? 'half' : 'open', gx: at(t, [[900, 0], [500, -1], [600, 1], [900, 0]]), pawL: null, pawR: null }), still: { eye: 'mad' } },
    pulled: { f: () => ({ eye: 'wide', pawL: null, pawR: null }), still: { eye: 'wide' } },
    boing: { ms: 660, f: t => ({ sy: at(t, [[83, 0.78], [83, 1.14], [83, 0.88], [83, 1.06], [328, 1]]), sx: at(t, [[83, 1.12], [83, 0.94], [83, 1.07], [411, 1]]), eye: t < 330 ? 'squint' : 'open' }), still: {} },
    wow: { ms: 1200, f: t => ({ eye: 'wide', dy: at(t, [[83, 1], [83, 3], [83, 2], [951, 1]]), ears: [8, 8] }), still: { eye: 'wide' } },
    yawn: { ms: 1500, f: t => ({ eye: t > 250 && t < 1150 ? 'squint' : 'sleep', sy: at(t, [[250, 1], [900, 1.1], [350, 1]]), ...(t > 250 && t < 1150 ? { pawL: { y: 11, x: -3 }, pawR: { y: 11, x: 3 } } : {}) }), still: { eye: 'sleep' } },
    doze: { f: t => ({ eye: 'sleep', dy: flip(t, 1100), props: P.zzz(t) }), still: { eye: 'sleep', props: P.zzz(1100) } },
    startle: { ms: 900, f: t => ({ eye: 'wide', dy: at(t, [[83, 4], [83, 6], [83, 3], [651, 0]]), dx: t > 250 && t < 600 ? flip(t, 83) : 0 }), still: { eye: 'wide' } },
    droop: { ms: 3200, f: t => ({ eye: 'sad', ears: [-30, -30], sy: flip(t, 900) ? 0.94 : 0.9 }), still: { eye: 'sad', ears: [-30, -30], sy: 0.92 } },
    /* 额度快没了瘫着的时候：爬起来做一个，做完瘫回去。两头都从瘫着的样子接上 */
    rise: { ms: 523, f: t => at(t, [[83, SLUMP], [110, { sink: 4, sy: 0.76, sx: 1.1, earH: 0.7, eye: 'half' }], [110, { sink: 6, sy: 0.84, sx: 1.1 }], [110, { sy: 1.1 }], [110, {}]]), still: {} },
    flop: { ms: 413, f: t => at(t, [[110, { sy: 1.1, eye: 'squint' }], [110, { sink: 6, sy: 0.84, sx: 1.1, eye: 'half' }], [110, { sink: 4, sy: 0.76, sx: 1.1, earH: 0.7, eye: 'half' }], [83, SLUMP]]), still: {} },
    /* 没事时的日常：一两秒一个，动静小，做完就接着待着 */
    heart: { ms: 2300, f: t => ({ eye: t < 1900 ? 'content' : 'open', dy: t < 1500 ? flip(t, 250) : 0, props: t < 2000 ? [P.heart(t < 300 ? -1 : -4, 20 + Math.floor(t / 420), t >= 300)] : [] }), still: { eye: 'content', props: [P.heart(-4, 23, true)] } },
    love: { ms: 2100, f: t => ({ eye: t < 1800 ? 'heart' : 'open', dy: at(t, [[90, 2], [90, 4], [90, 2], [1830, 0]]), ears: [8, 8], blush: t > 250 && t < 1800 }), still: { eye: 'heart', blush: true } },
    laugh: { ms: 2400, f: t => ({ eye: t < 2200 ? 'happy' : 'open', blush: t < 2200, dy: 0, lean: t < 2080 ? [0, 2, 2, 0, -2, -2][Math.floor(t / 115) % 6] : 0, pawL: null, pawR: null }), still: { eye: 'happy', blush: true, pawL: null, pawR: null } },
    hello: { ms: 1900, f: t => ({ eye: t < 1500 ? 'happy' : 'open', lean: 1, pawR: { x: 3 + (t < 1600 ? flip(t, 170) * 3 : 0), y: t < 1600 ? 14 : 6 } }), still: { eye: 'happy', pawR: { x: 6, y: 17 } } },
    wink: { ms: 1300, f: t => ({ eye: 'open', eyeR: t > 150 && t < 900 ? 'happy' : 'open', lean: t < 1000 ? 2 : 0, props: t > 220 && t < 900 ? [P.star(11 + Math.floor(t / 300) * 2, 18 + Math.floor(t / 220))] : [] }), still: { eyeR: 'happy', props: [P.star(13, 20)] } },
    hum: { ms: 3400, f: t => ({ eye: 'content', lean: Math.floor(t / 420) % 2 ? 2 : -2, props: [0, 1].filter(i => t > i * 1300 + 200 && t < i * 1300 + 1900).map(i => P.note((i ? 9 : -14) + flip(t, 300), 20 + Math.floor((t - i * 1300) / 330))) }), still: { eye: 'content', props: [P.note(10, 22)] } },
    // 整只缩下去，停一下；先冒耳朵尖，再冒到露眼睛，左右瞄；发现你在看，缩回去，再大大方方出来
    hide: { ms: 7100, out: 4855, f: t => ({ dy: 0, sink: at(t, [[83, 11], [83, 16], [83, 21], [750, 26], [110, 22], [700, 20], [110, 18], [110, 16], [110, 13], [2050, 12], [83, 16], [83, 21], [500, 26], [83, 17], [83, 10], [83, 5], [83, 6], [1900, 8]]), eye: at(t, [[4100, 'open'], [300, 'wide'], [500, 'open'], [1600, 'happy'], [600, 'open']]), gx: at(t, [[2350, 0], [650, -1], [750, 1], [400, 0]]), ears: at(t, [[1350, [0, 0]], [90, [-9, 0]], [90, [0, 0]], [90, [0, -9]], [90, [0, 0]]]), ...(t < 5000 ? { pawL: null, pawR: null } : {}) }), still: { eye: 'happy' } },
    // 两只手一直按着框沿：先往下压，再慢慢拔高，抖一抖，松下来
    stretch: { ms: 2900, f: t => ({ dy: 0, eye: t < 2150 ? 'squint' : t < 2600 ? 'content' : 'open', sy: at(t, [[110, 0.9], [380, 0.84], [110, 0.96], [110, 1.1], [110, 1.16], [1250, 1.26], [110, 1.1], [110, 0.94], [610, 1]]), sx: at(t, [[110, 1.05], [380, 1.1], [110, 1.05], [110, 1], [1360, 0.94], [110, 1], [110, 1.05], [610, 1]]), dx: t > 1150 && t < 1950 ? flip(t, 83) : 0 }), still: { eye: 'squint', sy: 1.2, sx: 0.94 } },
    /* 没事时的彩蛋：整只变一下再变回来。out 是开始往回变的时刻，被打断时直接跳到那里 */
    egg: { ms: 8200, out: 6400, f: (t, o) => {
      if (t < MORPH_MS) return morph(t, CURL, { form: egg(o.kind) });
      if (t >= 6400 && t < 6400 + MORPH_MS) return morph(t - 6400, { form: egg(o.kind, 0, 3) }, CURL);
      if (t > 6400) return { eye: 'happy', dy: at(t - 6400 - MORPH_MS, [[83, 2], [83, 4], [83, 2], [651, 0]]) };
      const rock = [0, 1, 2, 1, 0, -1, -2, -1][Math.floor(t / 95) % 8], k = t - MORPH_MS;
      return { dy: 0, form: egg(o.kind, k < 700 || (k > 2200 && k < 2900) || (k > 4400 && k < 4700) ? 0 : rock, k < 2900 ? 0 : k < 3900 ? 1 : k < 4700 ? 2 : 3) };
    }, still: { form: egg(0) } },
    talk: { ms: 7200, out: 6600, f: (t, o) => {
      const [a, b] = LINES[o.kind], say = (l, n) => ({ talk: [l, l.slice(0, Math.max(0, Math.floor(n / 110)))] });
      if (t < 2600) return { eye: t < 1900 ? 'open' : 'happy', dy: t < a.length * 110 ? flip(t, 220) : 0, ...say(a, t) };
      if (t < 4100) return { ...CURL, dy: 0, eye: 'squint', dx: flip(t, 83), sy: t < 2900 ? 0.9 : 1.1, white: [3200, 3600].some(k => t >= k && t < k + 140), ...say(a, 9999) };
      return { eye: t < 5000 ? 'half' : t < 6600 ? 'content' : 'open', sy: t < 4200 ? 0.9 : 1, blush: t > 5000 && t < 6600, ...(t < 6600 ? say(b, t - 4300) : {}) };
    }, still: { talk: [LINES[0][0], LINES[0][0]] } },
    eared: { ms: 9300, out: 7400, f: t => {
      if (t < 1300) return { gx: t < 600 ? -1 : 1, dy: 0, eye: 'open' };
      const k = t - 1300;
      if (k < MORPH_MS) return morph(k, CURL, { form: eared() });
      if (t >= 7400 && t < 7400 + MORPH_MS) return morph(t - 7400, { form: eared() }, CURL);
      if (t > 7400) return { eye: 'content', gx: 1, lean: Math.floor(t / 260) % 2 ? 1 : -1 };
      return { dy: 0, form: eared({ look: at(k - MORPH_MS, [[500, 0], [1300, -1], [300, 0], [1300, 1], [2000, 0]]), shut: [1500, 3500, 3700].some(b => k >= b && k < b + 110) }) };
    }, still: { form: eared() } },
  };

  const DAILY = ['heart', 'laugh', 'hello', 'wink', 'hum', 'love', 'hide', 'stretch'], RARE = ['egg', 'talk', 'eared'];

  /* ───── 画 ───── */

  const REST = { sink: 0, dx: 0, dy: 0, sx: 1, sy: 1, lean: 0, ears: [0, 0], earH: 1, eye: 'open', eyeR: null, gx: 0, gy: 0, pawL: null, pawR: null, props: null, clip: 99, form: null, white: false };
  // 小煤球：同一副长相，10×9 格手画
  const KID = ['.R......R.', 'RHR....RBR', 'RHHRRRRBBR', 'RHHHBBBBBR', 'RHHBBBBBBR', 'RHBBBBBBBR', 'RBBBBBBBDR', '.RDDDDDDR.', '..RRRRRR..'];

  class Sprite {
    constructor(kid = false) {
      this.kid = kid;
      this.el = document.createElement('canvas');
      this.el.width = COLS;
      this.el.height = ROWS;
      this.el.style.cssText = `position:absolute;left:${-CX * PX}px;top:${-GY * PX}px;width:${COLS * PX}px;height:${ROWS * PX}px;image-rendering:pixelated;pointer-events:none`;
      this.g = this.el.getContext('2d');
      this.mask = new Uint8Array(COLS * ROWS);
    }
    draw(pose) {
      const p = { ...REST, ...pose };
      for (const k of ['sink', 'dx', 'dy', 'lean']) p[k] = Math.round(p[k] * U);
      // 姿势没变就不重画：挂一整天也不费电
      const sig = JSON.stringify(p);
      if (sig === this.sig) return;
      this.sig = sig;
      this.clip = p.clip;
      this.mask.fill(0);
      const fine = p.form?.fine ?? 1;
      if (this.el.width !== COLS * fine) { this.el.width = COLS * fine; this.el.height = ROWS * fine; this.g.scale(fine, fine); } else this.g.clearRect(0, 0, COLS, ROWS);
      if (this.kid) this.drawKid(p); else if (p.form) this.drawForm(p); else this.drawBody(p);
      p.props?.filter(q => !q.top).forEach(q => this.stamp(q));
      if (!p.form) [p.pawL, p.pawR].forEach((q, i) => { if (q) this.hand(CX + (i ? 5 : -10) + Math.round((q.x || 0) * U), GY - 3 - Math.round((q.y || 0) * U)); });
      p.props?.filter(q => q.top).forEach(q => this.stamp(q));
    }
    drawBody(p) {
      const { g, mask: on } = this, gy = GY + p.sink - p.dy, cx = CX + p.dx, H = 18 * p.sy, src = new Float32Array(COLS * ROWS * 2);
      const ear = p.ears.map(d => clamp((1 + d / 34) * p.earH, 0.15, 1.45));
      for (let y = 0; y < ROWS; y += 1) for (let x = 0; x < COLS; x += 1) {
        // 回到原图的格子坐标再判断在不在轮廓里
        const X = (x + 0.5 - cx - Math.round(p.lean * (gy - y) / H)) / p.sx + 13;
        let Y = (y + 0.5 - gy) / p.sy + BOTTOM;
        const e = ear[X < 13 ? 0 : 1];
        if (e !== 1 && Y < 7.5 && Math.abs(X - 13) > 2.6) Y = 7.5 - (7.5 - Y) / e;
        if (!probe.isPointInPath(BODY, X * UNIT, Y * UNIT)) continue;
        const i = y * COLS + x;
        on[i] = 1;
        src[i * 2] = X - 0.5;
        src[i * 2 + 1] = Y - 0.5;
      }
      // 变形后探出来的单格削掉
      for (let i = COLS; i < on.length - COLS; i += 1) if (on[i] && on[i - 1] + on[i + 1] + on[i - COLS] + on[i + COLS] < 2) on[i] = 0;
      for (let y = 0; y < Math.min(ROWS, p.clip); y += 1) for (let x = 0; x < COLS; x += 1) {
        const i = y * COLS + x;
        if (!on[i]) continue;
        const edge = !on[i - 1] || !on[i + 1] || !on[i - COLS] || !on[i + COLS];
        g.fillStyle = edge ? C.rim : p.white ? C.eyeHi : (src[i * 2] + src[i * 2 + 1]) / 52 < 0.42 ? C.hi : src[i * 2 + 1] > 18.01 ? C.deep : C.body;
        g.fillRect(x, y, 1, 1);
      }
      if (p.white) return;
      const top = Math.round(gy - 11 * p.sy) + p.gy, sh = Math.round(p.lean * 0.55);
      if (p.blush && top + 3 < p.clip) { g.fillStyle = C.pink; for (const x of [-7, 5]) g.fillRect(cx + x + sh, top + 3, 2, 1); }
      [[-5, p.eye], [2, p.eyeR || p.eye]].forEach(([ex, k], i) => this.eye(k, Math.round(cx + ex * p.sx) + sh + p.gx, top, i, p.clip));
    }
    // 变身以后的样子：坐在框沿上，drop 是沉到框沿下面几格，lean 是顶上歪几格，fine 是一个大方格里横竖各几小格
    drawForm({ form: { map, pal, lean, drop = 0, fine = 1 }, white, dx, dy, clip }) {
      const h = map.length, u = 1 / fine, x0 = CX - map[0].length * u / 2 + dx;
      map.forEach((r, j) => {
        const y = GY - (h - drop - j) * u - dy, sh = Math.round(lean * (h - 1 - j) / (h - 1));
        if (y < clip) [...r].forEach((c, i) => {
          if (c === '.') return;
          const x = x0 + sh + i * u;
          this.mask[Math.floor(y) * COLS + Math.floor(x)] = 1;
          this.g.fillStyle = white && c !== 'k' ? C.eyeHi : pal[c];
          this.g.fillRect(x, y, u, u);
        });
      });
    }
    // 眼睛都从定稿那条 2×4 的竖条变出来
    eye(kind, x, top, right, clip) {
      const { g } = this, px = (a, b, w = 1, h = 1, c = C.eye) => { if (b >= clip) return; g.fillStyle = c; g.fillRect(a, b, w, Math.min(h, clip - b)); };
      const bar = (a, b, w, h) => { px(a, b, w, h); px(a, b, 1, 1, C.eyeHi); };
      if (kind === 'open') bar(x, top, 2, 4);
      else if (kind === 'tall') bar(x, top - 1, 2, 5);
      else if (kind === 'wide') bar(x - (right ? 0 : 1), top - 1, 3, 5);
      else if (kind === 'half') px(x, top + 1, 2, 2);
      else if (kind === 'shut') px(x, top + 2, 2, 1);
      else if (kind === 'sleep') px(x - (right ? 0 : 1), top + 2, 3, 1);
      else if (kind === 'off') px(x, top + 2, 2, 1, C.off);
      else if (kind === 'heart') { const a = x - (right ? 0 : 1); px(a, top, 1, 2, C.pink); px(a + 2, top, 1, 2, C.pink); px(a + 1, top + 1, 1, 2, C.pink); px(a, top, 1, 1, C.pinkL); }
      else if (kind === 'happy') { px(x, top + 2); px(x + 1, top + 1); px(x + 2, top + 2); } else if (kind === 'content') { px(x, top + 1); px(x + 1, top + 2); px(x + 2, top + 1); } else if (kind === 'squint') { const o = right ? 1 : 0; px(x + o, top); px(x + 1 - o, top + 1); px(x + o, top + 2); } else { const inner = (kind === 'mad') !== !!right; px(x + (inner ? 0 : 1), top, 1, 3); px(x + (inner ? 1 : 0), top + 1, 1, 2); }
    }
    drawKid(p) {
      const { g } = this, x0 = CX - 5 + p.dx, y0 = GY - KID.length - p.dy, ey = y0 + 3;
      KID.forEach((r, j) => [...r].forEach((c, i) => {
        if (c === '.') return;
        this.mask[(y0 + j) * COLS + x0 + i] = 1;
        g.fillStyle = { R: C.rim, H: C.hi, B: C.body, D: C.deep }[c];
        g.fillRect(x0 + i, y0 + j, 1, 1);
      }));
      g.fillStyle = p.eye === 'off' ? C.off : C.eye;
      for (const ex of [3, 6]) {
        const x = x0 + ex + p.gx;
        if (p.eye === 'wide') g.fillRect(x - (ex === 3 ? 1 : 0), ey, 2, 2); else if (p.eye === 'shut' || p.eye === 'off') g.fillRect(x, ey + 1, 1, 1); else if (p.eye === 'happy') g.fillRect(x, ey, 1, 1); else g.fillRect(x, ey, 1, 2);
      }
    }
    // 圆手：5×5 削四角，和身子一样外圈深、左上亮
    hand(x, y) {
      const { g } = this;
      g.fillStyle = C.rim;
      g.fillRect(x + 1, y, 3, 5);
      g.fillRect(x, y + 1, 5, 3);
      g.fillStyle = C.body;
      g.fillRect(x + 1, y + 1, 3, 3);
      g.fillStyle = C.hi;
      g.fillRect(x + 1, y + 1, 2, 1);
      g.fillRect(x + 1, y + 2, 1, 1);
    }
    // x 相对身体中线、y 相对框沿往上；cell 表示已经是格子数
    stamp({ map, pal, x, y, cell }) {
      const k = cell ? 1 : U, ox = CX + Math.round(x * k), oy = GY - Math.round(y * k);
      map.forEach((r, j) => [...r].forEach((c, i) => { if (pal[c]) { this.g.fillStyle = pal[c]; this.g.fillRect(ox + i, oy + j, 1, 1); } }));
    }
    // 这一点真的落在身上才算碰到，旁边的东西照样能点
    hit(cx, cy, pad) {
      const r = this.el.getBoundingClientRect(), s = r.width / COLS;
      if (!s) return false;
      const x = Math.floor((cx - r.left) / s), y = Math.floor((cy - r.top) / s);
      for (let b = y - pad; b <= y + pad; b += 1) for (let a = x - pad; a <= x + pad; a += 1) if (a >= 0 && b >= 0 && a < COLS && b < Math.min(ROWS, this.clip) && this.mask[b * COLS + a]) return true;
      return false;
    }
  }

  // 一个落点：自己一层定位，里面是画布
  class Spot {
    constructor(kid) {
      this.sprite = new Sprite(kid);
      this.host = document.createElement('div');
      this.host.className = 'mq-host';
      this.host.append(this.sprite.el);
    }
    put(layer, x, y) {
      if (this.host.parentNode !== layer) layer.append(this.host);
      const to = `translate(${Math.round(x / PX) * PX}px,${Math.round(y)}px)`;
      if (to !== this.to) this.host.style.transform = this.to = to;
    }
    show(v) { if (this.hidden === !v) return; this.hidden = !v; this.host.style.display = v ? '' : 'none'; }
  }

  /* ───── 值班 ───── */

  window.MeiqiuDuty = env => {
    const $ = q => document.querySelector(q), root = document.documentElement;
    const css = document.createElement('style');
    css.textContent = `.mq-page{position:absolute;left:0;top:0;width:0;height:0;z-index:29}.mq-host{position:absolute;left:0;top:0;width:0;height:0;pointer-events:none}html.mq-over,html.mq-over *{cursor:grab!important}html.mq-hold,html.mq-hold *{cursor:grabbing!important;user-select:none!important}html.mq-prop,html.mq-prop *{cursor:pointer!important}.mq-tip{position:fixed;left:0;top:0;z-index:85;pointer-events:none;padding:8px 12px;border-radius:9px;background:#141418;color:#fff;font-size:12px;line-height:1.5;white-space:nowrap;opacity:0;transition:opacity .12s}.mq-tip.show{opacity:1}.mq-talk{position:absolute;left:60px;bottom:32px;width:max-content;box-sizing:border-box;padding:6px 10px;background:#fff;color:${C.ink};font:500 14px/20px Inter,"PingFang SC","Noto Sans SC",system-ui,sans-serif;box-shadow:0 -4px ${C.rim},0 4px ${C.rim},-4px 0 ${C.rim},4px 0 ${C.rim}}.mq-talk::before{content:"";position:absolute;left:-4px;bottom:8px;width:4px;height:4px;background:#fff;box-shadow:-4px 0 ${C.rim},0 4px #fff,-4px 4px #fff,-8px 4px ${C.rim},-4px 8px ${C.rim}}.mq-talk i{font-style:normal;visibility:hidden}`;
    document.head.append(css);
    const mk = (cls, to) => { const e = document.createElement('div'); e.className = cls; e.setAttribute('aria-hidden', 'true'); to.append(e); return e; };
    // 和顶栏放在同一层里、比它低一级：往下滚时从顶栏底下过，不骑上去
    const layer = mk('mq-page', $('#toprow')?.parentElement ?? document.body), tip = mk('mq-tip', document.body), say = env.say ?? (() => {});
    const me = new Spot(false);
    let S = { run: 0, wait: 0, host: false, low: '', online: true, fresh: '' }, page = '', seated = false, gone = false;
    let mode = 'idle', mt = 0, act = null, queue = [], look = { x: 0, y: 0 }, gaze = null, near = false, pull = null;
    let quiet = 0, typed = 1e9, keys = 0, pokes = [], blinkIn = 2200, fidgetIn = 12_000, flash = 0, wave = 0, waveIn = 12_000, freshT = 0, bag = [], napAt = 0, rareIn = rnd(120_000, 200_000), rares = [];

    const setMode = m => { if (mode !== m) { mode = m; mt = 0; } };
    const play = (...names) => { const [a, ...rest] = names.map(n => (typeof n === 'string' ? { name: n, t: 0 } : { t: 0, ...n })); act = a; queue = rest; };
    const zoom = () => parseFloat(root.style.zoom) || 1;

    // 说话的气泡：框和尾巴是同一种大方格，字是正常的字；整句先占好位置，一个字一个字亮出来。右边放不下就折行
    const bubble = document.createElement('div');
    bubble.className = 'mq-talk';
    function talk(t) {
      if (!t) { bubble.remove(); return; }
      if (!bubble.isConnected) me.host.append(bubble);
      const key = t.join('|');
      if (key !== bubble.dataset.key) { bubble.dataset.key = key; const rest = document.createElement('i'); rest.textContent = t[0].slice(t[1].length); bubble.replaceChildren(t[1], rest); }
      bubble.style.maxWidth = `${Math.floor((innerWidth / zoom() - me.host.getBoundingClientRect().left / zoom() - 92) / 4) * 4}px`;
    }

    // 它待的那条边：首页输入框、报告框的上沿。别的页不出来
    function seat() {
      const r = (page === 'home' ? $('#compBox') : page === 'report' ? $('#s4live')?.firstElementChild : null)?.getBoundingClientRect();
      if (!r?.width) return null;
      const z = zoom(), o = layer.getBoundingClientRect();
      return { x: (r.right - o.left) / z - { home: 60, report: 76 }[page], y: (r.top - o.top) / z, left: (r.left - o.left) / z };
    }
    // 头顶上方的字离框沿多远：小的从字底下过时不跳高，免得盖住
    function headroom(at, x) {
      const e = page === 'home' && $('.hero-sub');
      if (!e) return 99;
      const g = document.createRange(), z = zoom(), o = layer.getBoundingClientRect();
      g.selectNodeContents(e);
      const r = g.getBoundingClientRect();
      return x > (r.left - o.left) / z - 24 && x < (r.right - o.left) / z + 24 ? at.y - (r.bottom - o.top) / z : 99;
    }

    const line = () => {
      if (S.ready === false) return '没读到工作台的状态';
      if (!S.online) return 'T3 Code 没在运行，看不到新消息';
      return [S.wait && `${S.wait} 件等你定`, S.fresh && (S.fresh === 'ok' ? '有一份做成了的报告没看' : '有一份停下来的报告没看'), S.run && `${S.run} 件进行中`, S.host && '夜班在跑', S.low].filter(Boolean).join('，') || '没有在做的，也没有等你的';
    };
    // 右手一次只举一样：又有等你定的又有新报告就轮着举，报告刚出来先举报告
    const held = () => { const l = [S.wait && 'wait', S.fresh && 'report'].filter(Boolean); return l.length < 2 ? l[0] : freshT > 0 ? 'report' : l[Math.floor(mt / 5000) % 2]; };

    // 没事：首页上手里什么都没拿。额度快没了也算没事（常浩 2026-12-11「照常玩」）。日常小动作轮着来，一轮里不重样
    const offDuty = () => page === 'home' && S.ready !== false && S.online && !S.run && !S.host && !held();
    // 工作台是克制的，它也平和点（常浩 2026-12-11）：自己做的动作放慢四成，摸它、戳它的反应不变
    const CALM = 1.4;
    // up：站着做的，额度快没了也不压扁；做完那一刻额度还低才瘫回去，中途恢复或变低都跟着当时的来
    const perform = a => play(...(S.low ? ['rise', a] : [a]).map(x => ({ ...(typeof x === 'string' ? { name: x } : x), up: true, slow: CALM })));
    const SAY = { heart: '冒个桃心', laugh: '笑', hello: '跟你招手', wink: '抛个媚眼', hum: '哼歌', love: '桃心眼', hide: '躲起来又冒出来', stretch: '伸懒腰', egg: '变回一颗蛋', talk: '说要进化', eared: '偷偷变成大耳朵怪' };
    function daily(name) {
      if (!bag.length) bag = [...DAILY].sort(() => Math.random() - 0.5);
      const k = name ?? bag.pop();
      perform(k);
      say(SAY[k], '没事的时候，隔半分钟左右一个');
    }

    // 变身、说要进化：比日常少见，三样轮着来。有活了、你开始写字、戳它一下，就提前变回来（躲猫猫太长，也这样提前出来）
    const rare = () => ACTS[act?.name]?.out, rush = () => { act.t = Math.max(act.t, rare()); };
    function special(name) {
      if (!rares.length) rares = [...RARE].sort(() => Math.random() - 0.5);
      const k = name ?? rares.pop();
      rareIn = rnd(300_000, 540_000);
      perform({ name: k, kind: Math.floor(Math.random() * 4) });
      say(SAY[k], '没事的时候，隔几分钟一个');
    }

    function dress(pose) {
      if (pull) return { sy: pull.sy, lean: pull.lean, sx: 1 / Math.sqrt(pull.sy), gx: 0, eye: 'wide', pawL: null, pawR: null };
      if (act && (rare() || /enter|duck|sulk/.test(act.name))) return {};
      const props = [], o = { props }, calm = !act || act.name === 'blink', free = mode === 'idle', t = mt;
      if (!S.online) { props.push(P.plug()); if (calm) Object.assign(o, { eye: 'off', dy: 0, gx: 0, gy: 0 }); return o; }
      if (S.run) {
        props.push(P.laptop(S.run, flash > 0 || still() || flip(t, 700)));
        if (calm && free) { const k = Math.floor(t / 180) % 14; o.pawL = { x: -4, y: k < 8 && !still() ? (k % 2) * 2 : 0 }; if (Math.floor(t / 1000) % 9 < 6 && !near) { o.gx = -1; o.gy = 1; } }
      }
      const h = held(), wv = wave > 0 && !still() ? flip(t, 160) * 2 : 0;
      if (h) {
        const ok = S.fresh === 'ok';
        o.badge = '';
        props.push(h === 'wait' ? P.sign(S.wait, 27 + wv) : P.paper(ok, 25 + wv));
        if (act?.name !== 'cheer') o.pawR = { x: 6, y: (h === 'wait' ? 9 : 12) + wv };
        if (calm && free && h === 'report' && (pose.eye ?? 'open') === 'open') { o.eye = ok ? 'happy' : 'sad'; if (!ok) o.ears = [-30, -30]; }
      }
      if (S.host) { props.push(P.moon()); if (calm && free && !still() && !o.gx && !near) o.gx = [0, -1, 0, 1][Math.floor(t / 1600) % 4]; }
      if (S.low && !act?.up) { const { eye, ...flat } = SLUMP; Object.assign(o, { badge: '', ...flat }); props.push(P.battery(still() || flip(t, 1300))); if (/open|tall/.test(o.eye ?? pose.eye ?? 'open')) o.eye = eye; }
      return o;
    }

    function tickMe(dt) {
      mt += dt;
      const run = a => (still() ? ACTS[a.name].still : ACTS[a.name].f(a.t, a));
      rareIn -= dt;
      if (act) {
        act.t += dt / (act.slow ?? 1);
        if (rare() && !offDuty()) rush();
        const ms = ACTS[act.name].ms;
        if (act.t >= (still() ? Math.min(900, ms) : ms)) { const { end } = act; let next = queue.shift(); if (next?.up && !offDuty()) next = null; act = next ?? (S.low && act.up && act.name !== 'flop' ? { name: 'flop', t: 0, up: true, slow: CALM } : null); end?.(); }
      }
      let pose = { sink: 8, clip: GY, pawL: {}, pawR: {}, ...run({ name: mode, t: mt }), ...(act ? run(act) : {}) };
      if (gaze) { gaze.ms -= dt; if (gaze.ms <= 0) gaze = null; }
      if (!act && mode === 'idle') { const g = gaze ?? look; pose.gx = g.x; pose.gy = g.y; if (near) pose.ears = [7, 7]; }
      const { props = [], ...more } = dress(pose);
      pose = { ...pose, ...more, props: [...(pose.props ?? []), ...props] };
      if (pose.badge && !still()) pose.props.push(P.badge(pose.badge));
      delete pose.badge;
      if (!still() && !act) {
        blinkIn -= dt;
        fidgetIn -= dt;
        if (blinkIn < 0) { blinkIn = rnd(2400, 5400); if ((pose.eye ?? 'open') === 'open') play('blink'); } else if (fidgetIn < 0 && mode === 'idle') {
          const off = offDuty();
          fidgetIn = off ? rnd(24_000, 42_000) : rnd(12_000, 24_000);
          if (off && !env.draft?.()) { if (rareIn < 0 && !tour && !kids.length && !gone) special(); else daily(); } else if (!near && !gaze) play(pick(['glanceL', 'twitch', 'wink2']));
        }
      }
      talk(pose.talk);
      delete pose.talk;
      if (!me.hidden) me.sprite.draw(pose);
    }

    /* ───── 彩蛋：一窝小的 ───── */

    let kids = [], want = null, popIn = 0, tour = null, tourIn = rnd(240_000, 360_000);
    const zone = at => { const right = at.x - (S.run || !S.online ? 124 : 72); return { left: Math.max(at.left + 30, right - 236), right }; };
    // 首页隔几分钟，三只小的排着队出来溜一圈，走到一处停下看看再回去。你在写字、它们已经有活时不出来
    function stroll(at, busy, dt) {
      const ok = page === 'home' && S.ready !== false && S.online && !still() && !busy && !gone;
      if (!tour) {
        tourIn -= dt;
        if (!ok || tourIn > 0 || kids.length || act || env.draft?.()) return null;
        const z = zone(at);
        tour = { to: Math.round(rnd(at.left + 30, Math.max(at.left + 31, z.right - 320))), rest: 0 };
        say('几个 agent 出来走走', '首页上隔几分钟一次');
      }
      if (!ok || env.draft?.()) tour.back = true;
      if (kids.length === 3 && kids.every(k => k.there)) { tour.rest += dt; if (tour.rest > 3200) tour.back = true; }
      if (tour.back && !kids.length) { tour = null; tourIn = rnd(600_000, 960_000); return null; }
      return tour.back ? null : { n: 3, tour: true };
    }
    function litter(at, dt) {
      const real = S.online && !gone ? env.litter?.() : null, w = real ?? stroll(at, false, dt), n = w?.n ?? 0, live = kids.filter(k => !k.leave), z = zone(at), f = dt / 83;
      if (real && tour) { tour = null; tourIn = rnd(600_000, 960_000); }
      want = w;
      popIn -= dt;
      if (live.length < n && popIn <= 0 && act?.name !== 'enter') {
        const no = [0, 1, 2].find(i => !live.some(q => q.no === i)) ?? 0;
        const k = { spot: new Spot(true), no, color: BLOCKS[no], who: w.tour ? CREW[no] : null, x: at.x - 16, h: 28, vx: rnd(-19, -16), vy: 4, dir: -1, load: false, step: 0, scare: 0, hopIn: rnd(2400, 5200), wait: 0 };
        if (still()) Object.assign(k, { x: z.right - no * 56, h: 0, vx: 0, vy: 0 });
        kids.push(k);
        popIn = w.tour ? 900 : 280;
        if (!act && mode !== 'doze') play('squash');
        if (!w.tour && live.length + 1 === n) say('大的吐出一窝小的', w.text);
      }
      // 溜达的和干活的不混着用：换了名目先回去再出来
      live.filter((k, i) => i >= n || !!k.who !== !!w?.tour).forEach(k => { k.leave = true; if (!k.who) say('小的蹦回大的身体里', '那条工作流不用它们了'); });
      kids = kids.filter(k => {
        const room = headroom(at, k.x), slot = w?.tour ? tour.to + k.no * 54 : z.right - k.no * 56, idle = !w?.busy;
        k.scare -= dt;
        let moving = false;
        if (k.h > 0 || k.vy > 0) { k.vy -= 1.7 * f; k.h = Math.max(0, k.h + k.vy * f * 2); k.x += k.vx * f; if (!k.h) { if (k.vx) k.wait = k.no * 900; k.vx = 0; k.vy = 0; } if (k.vx === 0) k.h = Math.min(k.h, Math.max(0, room - 46)); }
        if (still()) { if (k.leave) { k.spot.host.remove(); return false; } k.x = slot; } else if (k.leave) {
          // 溜达的排着队慢慢走回去，其余的跑回去
          const d = at.x - 20 - k.x, v = k.who && page === 'home' && !env.draft?.() ? 3.2 : 15;
          k.x += Math.sign(d) * Math.min(Math.abs(d), v * f);
          k.dir = 1;
          moving = true;
          if (Math.abs(d) < 70 && k.h <= 0 && !k.up) { k.up = true; k.vy = 8; k.h = 0.1; }
          if (Math.abs(d) < 8) { k.spot.host.remove(); if (!act && mode !== 'doze') play('squash'); return false; }
        } else if (!k.vx) {
          // 搬的时候错开出发，到头歇一下再折返，不挤成一团
          k.wait -= dt;
          const left = w?.tour ? at.left + 30 : z.left, run = k.scare > 0;
          const v = k.wait > 0 && !run && !idle ? 0 : (w?.tour ? 3.2 : S.low ? 2 : 5) * (run ? 2.6 : 1) * f, go = idle && !run ? slot : k.dir > 0 ? z.right : left, d = go - k.x;
          if (!v) { /* 歇着 */ } else if (Math.abs(d) > v) { k.x += Math.sign(d) * v; k.dir = Math.sign(d); moving = true; } else if (!idle || run) { k.x = go; if (k.dir > 0 && k.load) flash = 500; k.load = k.dir < 0; k.dir = -k.dir; k.wait = 260; } else { k.x = slot; k.there = true; }
          if (idle && !moving) { k.load = false; k.hopIn -= dt; if (k.hopIn < 0) { k.hopIn = rnd(2400, 5200); if (room > 90) { k.vy = 5; k.h = 0.1; } else k.dir = -k.dir; } }
        }
        if (moving) k.step += f * 0.6;
        const up = moving && room > 60 ? Math.floor(k.step) % 2 : 0, top = k.who ? { x: -2, y: 13.4 + up * 1.34, top: true, pal: k.who.pal, map: k.who.map } : k.load && !idle ? P.block(k.color, 13.4 + up * 1.34) : null;
        k.spot.put(layer, k.x, at.y - k.h);
        k.spot.sprite.draw({ dy: up, gx: moving || k.who ? k.dir : 1, eye: !S.online ? 'off' : k.scare > 0 || k.h > 4 ? 'wide' : w?.party ? 'happy' : 'open', props: top && [top] });
        return true;
      });
    }

    /* ───── 一拍一拍走 ───── */

    let last = performance.now(), timer = 0;
    function tick() {
      clearTimeout(timer);
      if (document.hidden) return;
      const now = performance.now(), dt = clamp(now - last, 0, 200);
      last = now;
      const next = env.status(), p = env.page();
      for (const k of Object.keys(S)) if (next[k] !== S[k]) { const up = next[k] > S[k]; if (page) { wave = 900; if (k === 'fresh' && next.fresh) freshT = 6000; say(null, { run: '进行中的件数变了', wait: '等你定的件数变了', host: '夜班开关变了', low: '额度余量变了', online: 'T3 连线变了', fresh: next.fresh ? '出了新报告' : '报告看过了' }[k]); if (!act && mode === 'idle') play(k === 'wait' && up ? 'wow' : 'nod'); } }
      S = { ...S, ...next };
      if (me.host.dataset.say !== line()) me.host.dataset.say = line();
      if (p !== page) { page = p; gone = false; seated = false; }
      const s = seat();
      if (!me.hidden && (!s || gone)) { touch.prop = touch.down = null; root.classList.remove('mq-over', 'mq-hold', 'mq-prop'); hint(null, ''); }
      me.show(!!s && !gone);
      if (s) {
        if (!seated) { seated = true; pull = null; touch.down = null; setMode('idle'); kids.forEach(k => k.spot.host.remove()); kids = []; popIn = 500; if (act?.name !== 'enter' || act.t) play('enter'); }
        me.put(layer, s.x, s.y);
        litter(s, dt);
      } else if (kids.length) { kids.forEach(k => k.spot.host.remove()); kids = []; }
      quiet += dt;
      typed += dt;
      freshT -= dt;
      flash -= dt;
      wave -= dt;
      waveIn -= dt;
      if (waveIn < 0) { waveIn = S.wait ? 20_000 : 30_000; wave = 640; }
      if (touch.pet > 0) { touch.pet -= dt; if (touch.pet <= 0) { touch.path = touch.turns = 0; if (mode === 'purr') setMode('idle'); } }
      if (quiet > 90_000 && mode === 'idle' && !act) { nap(); say('打哈欠，睡着了', '90 秒没人动'); }
      // 没事的时候只打个盹，自己醒：不然开着页面就一直在睡
      if (mode === 'doze' && mt > napAt && offDuty()) { setMode('idle'); quiet = 0; perform('stretch'); say('睡醒了，伸个懒腰', '打盹一分钟左右'); }
      if (typed > 4000 && typed - dt <= 4000 && env.draft?.()) { play('tilt'); say('歪头等你写完', '写到一半停了 4 秒'); }
      tickMe(dt);
      env.frame?.(me.hidden ? null : me.host);
      // 忙的时候 12 帧一秒；关了动效就 4 帧，只跟状态
      timer = setTimeout(tick, still() ? 250 : 83);
    }

    /* ───── 手：摸、戳、拎着拉长。只有真的落在身上才接，底下是按钮、输入框就让给它们 ───── */

    const touch = { prop: null, down: null, x: null, path: 0, turns: 0, dir: 0, pet: 0 }, yields = t => t.closest?.('button,a,input,textarea,[role=button],[role=radio],.pop,.toprow.scrolled');
    const wake = () => { if (mode === 'doze') { setMode('idle'); play('startle'); say('惊醒', '你回来了'); } quiet = 0; };
    // 牌子、报告、电脑各占哪一块（从身体中线和框沿量，3 像素一档）
    function propAt(e) {
      if (me.hidden || !S.online || pull) return '';
      const r = me.host.getBoundingClientRect(), k = 3 * zoom(), x = (e.clientX - r.left) / k, y = (r.top - e.clientY) / k;
      return x > 12 && x < 24 && y > 12 && y < 29 && held() ? held() : x > -30 && x < -15 && y > 0 && y < 10 && S.run ? 'run' : '';
    }
    const onMe = e => !me.hidden && me.sprite.hit(e.clientX, e.clientY, 0), kidAt = e => kids.find(k => k.spot.sprite.hit(e.clientX, e.clientY, 2));
    function hint(e, text) {
      tip.classList.toggle('show', !!text);
      if (!text) return;
      tip.textContent = text;
      const z = zoom();
      tip.style.transform = `translate(${Math.round(Math.min(innerWidth / z - tip.offsetWidth - 20, e.clientX / z + 14))}px,${Math.round(Math.max(4, e.clientY / z - 46))}px)`;
    }
    function poke() {
      if (rare()) { rush(); say('被你发现了，赶紧变回来', '点它'); return; }
      const now = performance.now();
      pokes = [...pokes.filter(t => now - t < 2600), now];
      if (pokes.length >= 4) { pokes = []; play('huff', 'sulk'); say('烦了，躲下去', '连戳 4 下'); return; }
      play('squash', pick(['hop', 'laugh', 'love', 'wink']));
      say('被戳了一下', '点它');
    }
    addEventListener('pointermove', e => {
      const d = touch.down, fast = touch.at && Math.abs(e.clientX - touch.x) / Math.max(8, e.timeStamp - touch.at) > 1.4;
      wake();
      if (d) {
        if (!d.drag && Math.hypot(e.clientX - d.x, e.clientY - d.y) > 7) { d.drag = true; act = null; setMode('pulled'); say('被你拎着拉长', '按住往上拖'); }
        if (d.drag) pull = { sy: clamp(1 + (d.y - e.clientY) / 90, 0.7, 1.5), lean: clamp((e.clientX - d.x) / 7, -8, 8) };
        return;
      }
      const r = me.host.getBoundingClientRect(), dx = e.clientX - r.left, dy = e.clientY - r.top + 30, far = Math.hypot(dx, dy), on = onMe(e), prop = propAt(e), kid = kidAt(e), free = !yields(e.target);
      near = far < 120;
      look = far > 520 ? { x: 0, y: 0 } : { x: Math.abs(dx) < 26 ? 0 : Math.sign(dx), y: dy < -40 ? -1 : dy > 40 ? 1 : 0 };
      if (on && touch.x !== null) {
        const mx = e.clientX - touch.x;
        touch.path += Math.abs(mx);
        if (mx && Math.sign(mx) !== touch.dir) { touch.turns += 1; touch.dir = Math.sign(mx); }
        if (touch.path > 70 && touch.turns >= 2) { touch.pet = 750; if (mode !== 'purr') { act = null; setMode('purr'); say('眯眼蹭手', '鼠标在它头上来回摸'); } }
      } else touch.path = touch.turns = 0;
      if (fast) for (const k of kids) { const b = k.spot.host.getBoundingClientRect(); if (Math.abs(b.left - e.clientX) < 50 && Math.abs(b.top - 18 - e.clientY) < 40 && k.scare <= 0) { k.scare = 1100; k.dir = Math.sign(b.left - e.clientX) || 1; say('小的吓跑了', '鼠标从它们头上快速划过'); } }
      touch.x = e.clientX;
      touch.at = e.timeStamp;
      root.classList.toggle('mq-prop', free && !!prop);
      root.classList.toggle('mq-over', free && !prop && on);
      hint(e, !free ? '' : prop === 'wait' ? '看等你定的事' : prop === 'report' ? '打开这份报告' : prop === 'run' ? '看正在做的' : kid ? (kid.who ? `${kid.who.name} 出来走走` : want?.text) : on && mode !== 'purr' ? line() : '');
    }, { passive: true });
    root.addEventListener('pointerleave', () => { near = false; look = { x: 0, y: 0 }; hint(null, ''); });
    let eat = false;
    addEventListener('pointerdown', e => {
      eat = false;
      // Mac 上按住 Control 点是右键，可能收不到松手
      if (e.button || e.ctrlKey || yields(e.target)) return;
      const prop = propAt(e), kid = kidAt(e);
      if (!prop && !kid && !onMe(e)) return;
      eat = true;
      e.preventDefault();
      hint(null, '');
      if (prop) { touch.prop = { prop, x: e.clientX, y: e.clientY }; return; }
      env.touched?.();
      if (kid) { kid.vy = 5; kid.h = 0.1; kid.scare = 500; return; }
      touch.down = { x: e.clientX, y: e.clientY };
      root.classList.add('mq-hold');
    }, true);
    // 按在它身上不抢输入框的焦点，也不触发底下的点击
    addEventListener('mousedown', e => { if (eat) e.preventDefault(); }, true);
    // 键盘按出来的点击（detail 是 0）不归它管
    addEventListener('click', e => { if (eat && e.detail) { eat = false; e.preventDefault(); e.stopPropagation(); } }, true);
    const letGo = () => {
      const d = touch.down;
      touch.down = null;
      root.classList.remove('mq-hold');
      if (!d) return;
      if (!d.drag) { poke(); return; }
      pull = null;
      setMode('idle');
      play('boing');
      say('弹回去', '松手');
    };
    // 牌子、报告、电脑：在同一样东西上按下又松开才算点，拖走了不算
    addEventListener('pointerup', e => {
      const p = touch.prop;
      touch.prop = null;
      if (p && propAt(e) === p.prop && Math.hypot(e.clientX - p.x, e.clientY - p.y) <= 7) setTimeout(() => env.open?.(p.prop));
      letGo();
      root.classList.toggle('mq-over', !yields(e.target) && onMe(e));
    }, true);
    addEventListener('pointercancel', () => { eat = false; touch.prop = null; letGo(); root.classList.remove('mq-over', 'mq-prop'); }, true);

    /* ───── 页面报来的事 ───── */

    const nap = () => { napAt = rnd(45_000, 75_000); play({ name: 'yawn', end: () => setMode('doze') }); };
    const ON = {
      focus: () => { play('nod'); look = { x: -1, y: 1 }; say('低头看你要写什么', '点进输入框'); },
      type: o => { typed = 0; if (o.big) { play('wow'); say('这么多！', '一次贴进来 80 字以上'); } else if (!act || /drum|blink|nod/.test(act.name)) { keys += 1; play({ name: 'drum', n: keys, gx: o.gx }); say('跟着你敲，眼睛追着光标', '每敲一个字'); } },
      clear: () => { play('shake'); say('咦，没了', '把写的全删掉'); },
      empty: () => { play('shake', 'tilt'); say('摇头：还没写呢', '没写就按发送'); },
      pick: () => { play('hop'); say('就这条！', '点了一条推荐'); },
      submit: () => { play({ name: 'duck', end: () => { gone = true; } }); say('缩下去，准备搬家', '按了发送'); },
      done: () => { freshT = 6000; play('enter', 'cheer'); say('举手欢呼', '打开一份做成了的报告'); },
      fail: () => { freshT = 6000; play('enter', 'droop'); say('耳朵耷拉下来', '打开一份没做成的报告'); },
      decided: () => { play('hop'); say('跳一下：少了一件', '你定完一件'); },
      gaze: o => { if (mode === 'idle') gaze = { x: Math.sign(Math.round(o.x * 2)), y: 1, ms: 260 }; },
      sleep: () => { nap(); say('打哈欠，睡着了', '90 秒没人动'); },
    };
    const event = (k, o = {}) => { if (k !== 'gaze') { quiet = 0; if (mode === 'doze') setMode('idle'); } if (rare() && /^(focus|type|clear)$/.test(k)) { if (k === 'type') typed = 0; rush(); return; } ON[k]?.(o); };
    document.addEventListener('visibilitychange', () => { last = performance.now(); if (document.hidden) hint(null, ''); else tick(); });
    tick();
    return { event, line, get kids() { return kids.filter(k => !k.leave).length; }, get state() { return { page, mode, act: act?.name ?? '', held: held() ?? '', pull, hidden: me.hidden, S }; }, host: me.host, poke, hold: p => { pull = p; setMode(p ? 'pulled' : 'idle'); if (!p) play('boing'); }, stroke: on => { act = null; setMode(on ? 'purr' : 'idle'); }, daily, special, tour: () => { if (!tour) tourIn = 0; }, scatter: () => kids.forEach(k => { k.scare = 1300; k.dir = pick([-1, 1]); }) };
  };
  Object.assign(window.MeiqiuDuty, { Sprite, ACTS, DAILY, RARE });
})();
