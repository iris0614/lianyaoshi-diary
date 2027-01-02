const state = {
  entries: new Map(),
  searchText: new Map(),
  catalog: [],
  activeId: null,
  year: "all",
  query: "",
  searchIds: null,
  view: "list",
  calY: new Date().getFullYear(),
  calM: new Date().getMonth(),
  calDate: "",
  gallery: [],
  galleryIndex: 0,
  annotations: {},
  calFilter: "all",
  annoDraftId: null,
  annoDirty: false,
  autosave: true,
};

const ANNO_KEY = "lianyaoshi-diary:annotations:v1";
const ANNO_SETTINGS_KEY = "lianyaoshi-diary:annotation-settings:v1";
const ANNO_NOTE_MAX = 4000;
const ANNO_DEBOUNCE_MS = 700;
let annoSaveTimer = 0;
let applyingRoute = false;

const $ = (id) => document.getElementById(id);
let searchToken = 0;
let previewUrls = [];

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (ch) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  }[ch]));
}

function unescapeMd(value) {
  return String(value).replace(/\\(.)/g, "$1");
}

function todayISO() {
  const now = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

function formatMeta(entry) {
  if (!entry.date) return "开篇";
  const [year, month, day] = entry.date.split("-").map(Number);
  const week = "日一二三四五六"[new Date(year, month - 1, day).getDay()];
  let text = `${year}年${month}月${day}日 · 星期${week}`;
  if (entry.time) text += ` · ${entry.time}`;
  return text;
}

function inline(raw) {
  const source = unescapeMd(raw);
  const re = /!\[([^\]]*)\]\(([^)]+)\)|\[([^\]]+)\]\(([^)]+)\)|\*\*([^*]+?)\*\*/g;
  let html = "";
  let last = 0;
  let match;
  while ((match = re.exec(source))) {
    html += escapeHtml(source.slice(last, match.index));
    if (match[0].startsWith("!")) {
      const src = safeImage(match[2]);
      if (src) html += `<img src="${escapeHtml(src)}" alt="${escapeHtml(match[1])}" loading="lazy">`;
    } else if (match[3] !== undefined) {
      const href = match[4].trim();
      if (/^https?:\/\//i.test(href)) {
        html += `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${escapeHtml(match[3])}</a>`;
      } else if (/^#entry\//.test(href)) {
        const id = href.slice("#entry/".length);
        html += `<a href="${escapeHtml(href)}" data-entry-id="${escapeHtml(id)}">${escapeHtml(match[3])}</a>`;
      } else {
        html += escapeHtml(match[3]);
      }
    } else {
      html += `<strong>${escapeHtml(match[5])}</strong>`;
    }
    last = match.index + match[0].length;
  }
  html += escapeHtml(source.slice(last));
  return html;
}

function safeImage(src) {
  const value = src.trim();
  if (
    value.startsWith("Images_attachments/") ||
    value.startsWith("uploads/") ||
    value.startsWith("data:image/") ||
    /^https?:\/\//i.test(value)
  ) {
    return value;
  }
  return "";
}

function metaOf(entry) {
  const markdown = entry.markdown || "";
  const plain = markdown
    .replace(/!\[[^\]]*\]\([^)]+\)/g, "")
    .replace(/[#>*_]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return {
    id: entry.id,
    date: entry.date || "",
    time: entry.time || "",
    title: entry.title || "无题",
    excerpt: plain.slice(0, 160),
    pinned: Boolean(entry.pinned),
    images: (markdown.match(/!\[[^\]]*\]\(/g) || []).length,
    seq: entry.seq || 0,
    user: Boolean(entry.user),
  };
}

function compareEntries(a, b) {
  if (a.date !== b.date) return a.date < b.date ? 1 : -1;
  const aTimed = a.time ? 1 : 0;
  const bTimed = b.time ? 1 : 0;
  if (aTimed !== bTimed) return bTimed - aTimed;
  if ((a.time || "") !== (b.time || "")) return a.time < b.time ? 1 : -1;
  return (a.seq || 0) - (b.seq || 0);
}

function rememberEntry(entry) {
  state.entries.set(entry.id, entry);
  state.searchText.set(
    entry.id,
    `${entry.title || ""}\n${entry.markdown || ""}`.replace(/!\[[^\]]*\]\([^)]+\)/g, " ").toLowerCase()
  );
}

function rebuildCatalog() {
  const items = [...state.entries.values()].map(metaOf);
  const pinned = items.filter((item) => item.pinned);
  const rest = items.filter((item) => !item.pinned).sort(compareEntries);
  state.catalog = pinned.concat(rest);
}

function openDb() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("lianyaoshi-diary", 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains("entries")) db.createObjectStore("entries", { keyPath: "id" });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function loadUserEntries() {
  try {
    const db = await openDb();
    return await new Promise((resolve, reject) => {
      const request = db.transaction("entries", "readonly").objectStore("entries").getAll();
      request.onsuccess = () => resolve(request.result || []);
      request.onerror = () => reject(request.error);
    });
  } catch (_) {
    return [];
  }
}

async function saveUserEntry(entry) {
  const db = await openDb();
  await new Promise((resolve, reject) => {
    const tx = db.transaction("entries", "readwrite");
    tx.objectStore("entries").put(entry);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

async function removeUserEntry(id) {
  const db = await openDb();
  await new Promise((resolve, reject) => {
    const tx = db.transaction("entries", "readwrite");
    tx.objectStore("entries").delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

function readAsDataURL(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

function deriveTitle(title, body) {
  const cleaned = title.replace(/\s+/g, " ").trim();
  if (cleaned) return cleaned.slice(0, 120);
  for (const line of body.split("\n")) {
    const text = line.replace(/[#>*_]+/g, "").trim();
    if (text && !text.startsWith("![")) return text.slice(0, 40);
  }
  return "无题";
}

function headingHtml(text) {
  const clean = unescapeMd(text).replace(/\*/g, "").replace(/\s+/g, " ").trim();
  const numbered = clean.match(/^(0\d|\d{1,2})\s+(.*)$/) || clean.match(/^(0\d)(\S.*)$/);
  if (numbered && Number(numbered[1]) <= 30 && !/^19\d{2}|^20\d{2}/.test(clean)) {
    return `<span class="num">${escapeHtml(numbered[1])}</span>${escapeHtml(numbered[2])}`;
  }
  return escapeHtml(clean);
}

function flowDiagram() {
  const tag = (text) => `<div class="tag">${text}</div>`;
  const arr = (extra = "") => `<div class="arr ${extra}"><i></i></div>`;
  const node = (cls, html) => `<div class="node ${cls}">${html}</div>`;
  const bubble = `${node("asset", "若集中追逐股票、房地产")}
    ${arr()}
    ${node("end asset", "<strong>资产价格上涨</strong><span>可能形成泡沫</span>")}`;
  return `<figure class="flow">
    <figcaption>央行放水后的资金去向与政策效果</figcaption>
    <div class="flow-top">
      ${node("", "央行放水：降息、购买资产等")}
      ${arr()}
      ${node("", "货币与信贷传导")}
    </div>
    <div class="flow-gate">
      <div class="gate-col">
        ${tag("传导受阻")}
        ${arr()}
        ${node("", "资金需求弱、银行惜贷<br>或居民企业还债")}
        ${arr()}
        ${node("end", "<strong>刺激效果有限</strong>")}
      </div>
      <div class="gate-col pass-col">
        ${tag("传导成功")}
        <div class="pass-elbow" aria-hidden="true"><i></i></div>
        ${arr("long")}
      </div>
    </div>
    ${node("judge absorb", "实体经济吸纳能力如何？")}
    <div class="fork3">
      <div class="bar" aria-hidden="true"></div>
      <section class="col real">
        ${tag("较强")}
        ${arr()}
        ${node("real", "投资、生产、就业<br>与消费")}
        ${arr()}
        ${node("end real", "<strong>收入与需求增长</strong><span>可能推升物价</span>")}
      </section>
      <div class="rest">
        ${tag("较弱")}
        ${arr()}
        ${node("judge", "资本项目开放程度？")}
        <div class="two">
          <div class="col mid">
            ${tag("受限")}
            ${arr()}
            ${node("asset", "资金更倾向留在国内")}
            <div class="recv d-only" aria-hidden="true"></div>
            <div class="d-only">${bubble}</div>
            <div class="m-only">${arr()}${bubble}</div>
          </div>
          <div class="col out-col">
            ${tag("开放")}
            ${arr()}
            ${node("judge", "实际资本流向？")}
            <div class="to-mid d-only"><i></i><b>留在国内／净流入</b></div>
            <div class="m-only">
              ${tag("留在国内／净流入")}
              ${arr()}
              ${bubble}
            </div>
            ${tag("净流出")}
            ${arr()}
            ${node("out", "本币承受贬值压力<span>刺激可能向海外溢出</span>")}
            ${tag("折算")}
            ${arr()}
            ${node("judge", "本币M2增长与汇率变化")}
            <div class="pair m2-pair">
              <div class="m2-up">
                ${node("end out", "<strong>美元计价<br>M2上升</strong>")}
              </div>
              <div class="m2-down">
                ${node("out", "<strong>美元计价<br>M2下降</strong><span>本币M2的美元折算价值下降</span>")}
                ${arr()}
              </div>
            </div>
            ${node("out", "若伴随美元债偿付压力上升、美元融资趋紧，或央行为稳汇率而收紧")}
            ${arr()}
            ${node("end out", "<strong>国内金融条件可能收紧</strong><span>抵消部分放水效果</span>")}
          </div>
        </div>
      </div>
    </div>
    <p class="foot">依据原文机制整理；各路径均为条件性结果，美元折算变化不等同于国内货币紧缩。</p>
  </figure>`;
}

function spreadDiagram() {
  const arr = (extra = "") => `<div class="arr ${extra}"><i></i></div>`;
  const node = (cls, html) => `<div class="node ${cls}">${html}</div>`;
  const branch = (cls, state, read) => `<div class="branch">
      ${node(cls, state)}
      ${arr("dash")}
      ${node("read", read)}
    </div>`;
  const path = (label, state, read, cond, end) => `<section class="path">
      <div class="tag">${label}</div>
      ${arr("mob")}
      ${node("m3", state)}
      ${arr("dash")}
      ${node("read", read)}
      ${arr("dash")}
      ${node("read", cond)}
      ${arr("dash")}
      ${node("end", end)}
    </section>`;
  return `<figure class="spread">
    <figcaption>美债期限利差劈叉：不同情景与后续演化</figcaption>
    <p class="legend"><i class="y2"></i><span>10Y－2Y</span><i class="m3"></i><span>10Y－3M</span><i class="d23"></i><span>2Y－3M</span></p>
    <div class="metrics">
      ${node("y2", "<strong>10Y－2Y</strong><span>10年期收益率－2年期收益率</span>")}
      ${node("m3", "<strong>10Y－3M</strong><span>10年期收益率－3个月收益率</span>")}
      <div class="metric-diff">
        ${node("d23", "<strong>两者之差</strong><span>（10Y－3M）－（10Y－2Y）<br>＝2Y－3M</span>")}
        <p>衡量两个期限利差之间的距离；<br>距离扩大不一定意味着二者方向相反。</p>
      </div>
    </div>
    ${arr()}
    ${node("hub", "两个期限利差发生分化")}
    ${arr("plain")}
    <div class="fork-wrap">
      <div class="bar desk" aria-hidden="true"><i></i><i></i></div>
      <div class="scenes">
        <section class="scene">
          <div class="tag">情景A</div>
          ${arr("mob")}
          <div class="pair">
            ${branch("y2", "10Y－2Y<br>缩窄／倒挂", "作者解释：<br>全球增长预期转弱，<br>紧缩压力显现。")}
            ${branch("m3", "10Y－3M维持较高<br>水平或继续扩大", "作者解释：<br>美国经济相对仍强，<br>尚未同步走弱。")}
          </div>
          <div class="join desk" aria-hidden="true"><b></b><i></i></div>
          ${arr("mob")}
          ${node("end", "<strong>美国相对强，<br>全球相对弱。</strong>")}
        </section>
        <section class="scene">
          <div class="tag">情景B</div>
          ${arr("mob")}
          <div class="pair">
            ${branch("y2", "10Y－2Y扩大", "作者解释：<br>全球增长环境较好。")}
            ${branch("m3", "10Y－3M相对更强，<br>且两个利差的<br>距离扩大", "作者解释：<br>美国经济比<br>全球平均更强。")}
          </div>
          <div class="join desk" aria-hidden="true"><b></b><i></i></div>
          ${arr("mob")}
          ${node("end", "<strong>全球较好，<br>美国更强。</strong>")}
        </section>
      </div>
    </div>
    <div class="bridge">
      <div class="stem desk" aria-hidden="true"></div>
      <p class="shared">以上是文章的宏观解释，不是期限利差与地区增长之间的一一对应关系。</p>
    </div>
    <div class="to-q desk" aria-hidden="true"><i></i></div>
    <p class="mob from-a">承接情景A：美国相对强，全球相对弱</p>
    ${arr("mob")}
    ${node("judge m3", "未来10Y－3M如何变化？")}
    ${arr("plain desk")}
    <div class="fork-wrap paths-wrap">
      <div class="bar desk three" aria-hidden="true"><i></i><i></i><i></i></div>
      <div class="paths">
        ${path(
          "路径1",
          "开始收缩，<br>甚至倒挂",
          "作者解释：<br>美国增长也开始转弱",
          "若全球经济联动仍强：<br>全球放缓向美国传导",
          "<strong>此前分化可能转为共同走弱</strong><span>衰退风险信号增强</span>"
        )}
        ${path(
          "路径2",
          "维持高位或进一步扩大，<br>同时10Y－2Y仍倒挂",
          "作者解释：<br>美国保持相对韧性，<br>全球仍弱",
          "可能解释：<br>经济周期分化持续，<br>逆全球化或地缘因素削弱联动",
          "<strong>美国独强的格局延续</strong>"
        )}
        ${path(
          "路径3",
          "停止扩大，<br>但尚未明显收缩",
          "作者解释：<br>美国相对强势<br>可能接近拐点",
          "下一步观察：<br>是否转为持续收缩",
          "<strong>进入观察阶段</strong><span>尚不能确认衰退</span>"
        )}
      </div>
      <p class="caveat">「分化收敛」仍需结合10Y－2Y的同期变化判断，不得仅凭10Y－3M下降直接认定。</p>
    </div>
    <aside class="watch">
      <div class="node d23"><strong>2Y－3M：两个利差的相对位置</strong></div>
      <ul>
        <li>＞0：10Y－3M高于10Y－2Y。</li>
        <li>＝0：两个利差相等。</li>
        <li>＜0：10Y－3M低于10Y－2Y，意味着2Y低于3M。</li>
      </ul>
      <p>文章将2Y－3M倒挂视为危机阶段的观察信号；这是历史经验解释，不是危机必然发生的充分条件。</p>
    </aside>
    <ol class="limits">
      <li>3个月收益率更贴近近期政策利率；2年期还包含未来政策路径预期；10年期同时受增长、通胀、期限溢价及全球资金需求影响。</li>
      <li>“短债是美国，长债是世界”是文章的简化分析视角，不是严格定义。</li>
      <li>10Y－3M扩大不能单独证明美国经济强，10Y－2Y倒挂也不能单独证明全球经济衰退。</li>
      <li>利差扩大或缩窄，需要检查各期限收益率分别如何变化。</li>
      <li>本图分析文章所描述的历史情景，不标注为当前市场状态。</li>
    </ol>
    <p class="foot">依据原文分析框架整理；条件性解释不代表确定因果。</p>
  </figure>`;
}

function tgaDiagram() {
  const arr = (extra = "") => `<div class="arr ${extra}"><i></i></div>`;
  const node = (cls, html) => `<div class="node ${cls}">${html}</div>`;
  const solid = (cls, items) => items.map((html, i) => `${i ? arr() : ""}${node(cls, html)}`).join("");
  const dashed = (cls, items) => items.map((html, i) => `${i ? arr("dash") : ""}${node(cls, html)}`).join("");
  return `<figure class="mech">
    <figcaption>“美联储 × 美国财政部：TGA、准备金与市场预期的传导机制”</figcaption>
    <p class="question"><strong>“TGA余额下降，是否必然带来市场流动性持续宽松？”</strong></p>
    <p class="legend"><span><i class="treas"></i>财政部／TGA</span><span><i class="fed"></i>美联储</span><span><i class="rsv"></i>准备金</span><span><i class="mkt"></i>市场预期</span><span><i class="solid"></i>实线：账户结算或资产负债表</span><span><i class="dashed"></i>虚线：条件性宏观传导</span></p>

    <p class="layer">一、财政与货币如何改变准备金</p>
    <div class="split">
      <section class="panel treas">
        <h3>财政部：发债与支出</h3>
        <div class="tag">路径A：发债融资并将资金留存在TGA</div>
        ${solid("treas", [
          "认购资金结算进入TGA",
          "TGA余额上升",
          "在其他条件不变时，<br>银行体系准备金下降"
        ])}
        <div class="tag">路径B：财政部从TGA支付支出</div>
        ${solid("treas", [
          "收款人的银行存款增加",
          "收款银行在美联储的准备金增加",
          "TGA余额下降"
        ])}
        <p class="note">这里区分“发债筹资”与“财政支出”，不能将二者统称为同一种流动性影响。</p>
      </section>
      <section class="panel fed">
        <h3>美联储：资产购买与资产收缩</h3>
        <div class="tag">路径A：美联储在二级市场购买证券</div>
        ${solid("fed", [
          "美联储资产增加",
          "银行体系准备金通常增加"
        ])}
        <div class="tag">路径B：缩表</div>
        ${solid("fed", [
          "在其他条件不变时，<br>准备金面临下降压力"
        ])}
        ${node("fed taper", "减少购债／Taper：新增购买放缓，不等于立即缩表，也不等于准备金必然下降。")}
      </section>
    </div>
    <div class="merge desk" aria-hidden="true"><b></b><i></i></div>
    ${arr("mob")}
    ${node("rsv hub", "<strong>准备金变化取决于多项资产负债表变化的净结果。</strong>")}
    ${arr()}
    <p class="formula"><strong>Δ准备金 ≈ Δ美联储资产－ΔTGA－Δ逆回购－Δ流通现金－Δ其他净负债</strong></p>
    <p class="note">简化资产负债表关系；不能直接写成“准备金余额＝扩表速度－财政刺激速度”。</p>

    <p class="layer">二、TGA下降时，美联储如何影响最终结果</p>
    ${node("treas", "TGA下降：财政支出释放资金")}
    <div class="stem desk" aria-hidden="true"></div>
    <div class="fork">
      <div class="rail desk" aria-hidden="true"><b></b><i></i><i></i><i></i></div>
      <section class="branch">
        ${arr("mob")}
        <div class="tag">情景A：美联储继续购债</div>
        ${solid("fed", [
          "购债与TGA下降<br>均可能增加准备金",
          "若其他因素未抵消，<br>准备金上升",
          "银行体系流动性更充裕"
        ])}
      </section>
      <section class="branch">
        ${arr("mob")}
        <div class="tag">情景B：美联储减少购债</div>
        ${solid("fed", [
          "来自购债的<br>准备金增量减少",
          "是否仍增加，取决于<br>TGA及其他项目变化",
          "不能直接判断<br>为流动性收缩"
        ])}
      </section>
      <section class="branch">
        ${arr("mob")}
        <div class="tag">情景C：美联储缩表</div>
        ${solid("fed", [
          "缩表与TGA下降<br>的影响方向相反",
          "比较双方规模<br>及其他项目变化",
          "最终准备金可能上升、<br>持平或下降"
        ])}
      </section>
    </div>
    <p class="note">财政支出并不意味着美联储必然对冲；美联储的应对取决于政策目标及市场条件。</p>
    <aside class="aside">准备金充裕不等于信贷、投资或风险资产必然上涨；还受银行资产负债表约束、融资需求与风险偏好影响。</aside>

    <p class="layer">三、实际利率与资产的传导</p>
    <div class="split">
      <section class="panel treas">
        <div class="tag">路径A</div>
        ${dashed("treas", [
          "财政刺激与需求恢复预期",
          "可能推升通胀预期"
        ])}
      </section>
      <section class="panel fed">
        <div class="tag">路径B</div>
        ${dashed("fed", [
          "美联储购债与宽松预期",
          "可能压低名义收益率及期限溢价"
        ])}
      </section>
    </div>
    <div class="merge dash desk" aria-hidden="true"><b></b><i></i></div>
    ${arr("dash mob")}
    <p class="formula mkt"><strong>实际利率 ≈ 名义利率－通胀预期</strong></p>
    ${arr("dash")}
    ${node("mkt", "若名义利率受到抑制，同时通胀预期上升")}
    ${arr("dash")}
    ${node("mkt end", "<strong>实际利率下降</strong>")}
    <div class="stem dash desk" aria-hidden="true"></div>
    <div class="fork outcomes">
      <div class="rail dash desk" aria-hidden="true"><b></b><i></i><i></i><i></i></div>
      <section class="branch">
        ${arr("dash mob")}
        ${node("mkt", "<strong>黄金的持有机会成本下降。</strong><span>其他条件不变时</span>")}
      </section>
      <section class="branch">
        ${arr("dash mob")}
        ${node("mkt", "<strong>资产估值获得支持。</strong><span>其他条件不变时</span>")}
      </section>
      <section class="branch">
        ${arr("dash mob")}
        ${node("mkt", "<strong>美元及新兴市场<br>资金流动受到影响。</strong><span>方向还取决于相对利率与风险偏好</span>")}
      </section>
    </div>
    <div class="reverse">
      <div class="tag">相反方向</div>
      ${dashed("mkt", [
        "若市场预期宽松减弱",
        "实际利率可能先行上升",
        "黄金及高估值资产可能承压"
      ])}
    </div>

    <p class="layer">四、为什么政策尚未落地，市场已经变化？</p>
    <div class="compare">
      <section class="panel rsv">
        <h3>实际状态</h3>
        <ul>
          <li>准备金余额。</li>
          <li>TGA余额。</li>
          <li>美联储资产规模及实际购债。</li>
          <li>逆回购等其他负债项目。</li>
        </ul>
        <p class="result">反映已发生的账户与政策变化。</p>
      </section>
      <div class="bidi"><i></i><span>相互验证；<br>可能不同步。</span></div>
      <section class="panel mkt">
        <h3>市场隐含预期</h3>
        <ul>
          <li>实际利率及其期限结构。</li>
          <li>短期利率与政策利率预期。</li>
          <li>黄金等资产价格。</li>
        </ul>
        <p class="result">包含未来政策、增长、通胀与风险溢价的定价。</p>
      </section>
    </div>
    <p class="seq-label">预期传导顺序</p>
    <div class="seq">
      ${node("fed", "美联储沟通变化")}
      <div class="harr desk" aria-hidden="true"></div>
      ${arr("dash mob")}
      ${node("mkt", "市场调整未来政策预期")}
      <div class="harr desk" aria-hidden="true"></div>
      ${arr("dash mob")}
      ${node("mkt", "利率与资产价格<br>可能先变化")}
      <div class="harr desk" aria-hidden="true"></div>
      ${arr("dash mob")}
      ${node("rsv", "后续政策操作及<br>准备金数据再体现")}
    </div>
    <p class="note">示意路径，并非固定先后顺序；实际利率不只反映准备金预期。</p>

    <aside class="history"><strong>文章借2011—2014年的经历说明：购债仍在继续，市场也可能提前交易未来宽松减弱。</strong></aside>
    <p class="conclusion"><strong>不能只看TGA，也不能只看美联储是否仍在购债；需要同时看准备金的净变化，以及市场对未来政策路径的预期。</strong></p>
    <p class="foot">依据2021年2月28日日记整理；账户机制与条件性市场推演分开呈现。</p>
  </figure>`;
}

function renderMarkdown(markdown) {
  const lines = String(markdown || "").replace(/\r\n/g, "\n").split("\n");
  const html = [];
  let index = 0;

  while (index < lines.length) {
    const trimmed = lines[index].trim();
    if (!trimmed) {
      index += 1;
      continue;
    }

    const image = trimmed.match(/^!\[([^\]]*)\]\(([^)]+)\)$/);
    if (image) {
      const src = safeImage(image[2]);
      if (src && src.includes("monetary-policy-flow")) {
        html.push(flowDiagram());
      } else if (src && src.includes("yield-spread-fork")) {
        html.push(spreadDiagram());
      } else if (src && src.includes("tga-reserves-mechanism")) {
        html.push(tgaDiagram());
      } else if (src) {
        html.push(`<figure><img src="${escapeHtml(src)}" alt="${escapeHtml(unescapeMd(image[1]))}" loading="lazy"></figure>`);
      }
      index += 1;
      continue;
    }

    const heading = trimmed.match(/^(#{1,4})\s+(.*)$/);
    if (heading) {
      const level = heading[1].length;
      const tag = level <= 2 ? "h2" : level === 3 ? "h3" : "h4";
      html.push(`<${tag}>${headingHtml(heading[2])}</${tag}>`);
      index += 1;
      continue;
    }

    if (/^\*\*\d{1,2}\*\*/.test(trimmed) && trimmed.length < 80) {
      html.push(`<h3>${headingHtml(trimmed)}</h3>`);
      index += 1;
      continue;
    }

    if (/^(-{3,}|\*{3,})$/.test(trimmed)) {
      html.push("<hr>");
      index += 1;
      continue;
    }

    if (trimmed.startsWith(">")) {
      const quote = [];
      while (index < lines.length && lines[index].trim().startsWith(">")) {
        const text = lines[index].trim().replace(/^>\s?/, "");
        if (text) quote.push(`<p>${inline(text)}</p>`);
        index += 1;
      }
      html.push(`<blockquote>${quote.join("")}</blockquote>`);
      continue;
    }

    if (/^[-*]\s+/.test(trimmed)) {
      const items = [];
      while (index < lines.length && /^[-*]\s+/.test(lines[index].trim())) {
        items.push(`<li>${inline(lines[index].trim().replace(/^[-*]\s+/, ""))}</li>`);
        index += 1;
      }
      html.push(`<ul>${items.join("")}</ul>`);
      continue;
    }

    if (/^\d+\.\s+/.test(trimmed)) {
      const items = [];
      while (index < lines.length && /^\d+\.\s+/.test(lines[index].trim())) {
        items.push(`<li>${inline(lines[index].trim().replace(/^\d+\.\s+/, ""))}</li>`);
        index += 1;
      }
      html.push(`<ol>${items.join("")}</ol>`);
      continue;
    }

    html.push(`<p>${inline(trimmed)}</p>`);
    index += 1;
  }
  return html.join("\n");
}

function datedEntries() {
  return state.catalog.filter((entry) => entry.date && !entry.pinned);
}

function nowIso() {
  return new Date().toISOString();
}

function emptyAnnotation(entryId) {
  return { entryId, starred: false, note: "", updatedAt: "" };
}

function normalizeAnnotation(raw, fallbackId) {
  if (!raw || typeof raw !== "object") return null;
  const entryId = String(raw.entryId || fallbackId || "").trim();
  if (!entryId) return null;
  const note = String(raw.note == null ? "" : raw.note).replace(/\r\n/g, "\n");
  return {
    entryId,
    starred: Boolean(raw.starred),
    note: note.slice(0, ANNO_NOTE_MAX),
    updatedAt: typeof raw.updatedAt === "string" && raw.updatedAt ? raw.updatedAt : "",
  };
}

function loadAnnotationSettings() {
  try {
    const raw = JSON.parse(localStorage.getItem(ANNO_SETTINGS_KEY) || "null");
    if (raw && typeof raw.autosave === "boolean") state.autosave = raw.autosave;
  } catch (_) {
    state.autosave = true;
  }
}

function saveAnnotationSettings() {
  try {
    localStorage.setItem(ANNO_SETTINGS_KEY, JSON.stringify({
      autosave: state.autosave,
      debounceMs: ANNO_DEBOUNCE_MS,
    }));
  } catch (_) {
    /* ignore */
  }
}

function loadAnnotations() {
  const next = {};
  try {
    const raw = JSON.parse(localStorage.getItem(ANNO_KEY) || "null");
    const source = raw && raw.annotations && typeof raw.annotations === "object"
      ? raw.annotations
      : raw;
    if (source && typeof source === "object" && !Array.isArray(source)) {
      Object.keys(source).forEach((key) => {
        const item = normalizeAnnotation(source[key], key);
        if (item) next[item.entryId] = item;
      });
    } else if (Array.isArray(source)) {
      source.forEach((row) => {
        const item = normalizeAnnotation(row);
        if (item) next[item.entryId] = item;
      });
    }
  } catch (_) {
    /* ignore broken storage */
  }
  state.annotations = next;
}

function persistAnnotations() {
  const payload = {
    version: 1,
    updatedAt: nowIso(),
    annotations: state.annotations,
  };
  try {
    localStorage.setItem(ANNO_KEY, JSON.stringify(payload));
    return true;
  } catch (_) {
    setHeartStatus("标注没有存上，可能是浏览器空间不足。");
    return false;
  }
}

function getAnnotation(entryId) {
  const found = state.annotations[entryId];
  return found ? { ...found } : emptyAnnotation(entryId);
}

function isStarred(entryId) {
  const found = state.annotations[entryId];
  return Boolean(found && found.starred);
}

function noteText(entryId) {
  const found = state.annotations[entryId];
  return found && found.note ? found.note : "";
}

function writeAnnotation(entryId, patch) {
  const current = getAnnotation(entryId);
  const next = {
    entryId,
    starred: patch.starred == null ? current.starred : Boolean(patch.starred),
    note: patch.note == null ? current.note : String(patch.note).replace(/\r\n/g, "\n").slice(0, ANNO_NOTE_MAX),
    updatedAt: nowIso(),
  };
  if (!next.starred && !next.note.trim()) delete state.annotations[entryId];
  else state.annotations[entryId] = next;
  persistAnnotations();
  return getAnnotation(entryId);
}

function formatSavedAt(iso) {
  if (!iso) return "尚未保存";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "尚未保存";
  const pad = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function noteSummary(note, limit = 42) {
  const text = String(note || "").replace(/\s+/g, " ").trim();
  if (!text) return "";
  return text.length > limit ? `${text.slice(0, limit)}…` : text;
}

function orphanAnnotationCount() {
  return Object.keys(state.annotations).filter((id) => !state.entries.has(id)).length;
}

function dateMarks(date) {
  const items = entriesOn(date);
  let starred = false;
  const notes = [];
  items.forEach((entry) => {
    const anno = state.annotations[entry.id];
    if (!anno) return;
    if (anno.starred) starred = true;
    const summary = noteSummary(anno.note, 36);
    if (summary) notes.push(`${entry.title}：${summary}`);
  });
  return { starred, notes, hasNote: notes.length > 0 };
}

function entryIdFromHash() {
  const hash = String(location.hash || "");
  const match = hash.match(/^#entry\/(.+)$/);
  if (!match) return "";
  try {
    return decodeURIComponent(match[1]);
  } catch (_) {
    return match[1];
  }
}

function writeEntryHash(id, mode) {
  if (!id) return;
  const next = `#entry/${encodeURIComponent(id)}`;
  if (location.hash === next) return;
  applyingRoute = true;
  if (mode === "replace") history.replaceState(null, "", next);
  else history.pushState(null, "", next);
  applyingRoute = false;
}

function setHeartStatus(text) {
  const node = $("heartStatus");
  if (node) node.textContent = text || "";
}

function syncHeartButton(entryId) {
  const button = $("heartBtn");
  if (!button) return;
  const starred = isStarred(entryId);
  button.classList.toggle("on", starred);
  button.setAttribute("aria-pressed", String(starred));
  button.setAttribute("aria-label", starred ? "取消心标（星标/收藏）" : "加入心标（星标/收藏）");
  const icon = button.querySelector("[data-heart-icon]");
  if (icon) icon.textContent = starred ? "♥" : "♡";
  const label = button.querySelector("[data-heart-label]");
  if (label) label.textContent = starred ? "已心标" : "心标";
}

function updateNoteMeta(entryId, note) {
  const count = $("annoCount");
  const saved = $("annoSaved");
  const hint = $("annoHint");
  const text = String(note || "");
  if (count) count.textContent = `${Math.min(text.length, ANNO_NOTE_MAX)} / ${ANNO_NOTE_MAX}`;
  const anno = getAnnotation(entryId);
  if (saved) saved.textContent = anno.updatedAt ? `最近保存 ${formatSavedAt(anno.updatedAt)}` : "尚未保存";
  if (hint) {
    hint.hidden = isStarred(entryId) || !text.trim();
  }
}

function saveCurrentNote(options = {}) {
  const entryId = state.annoDraftId;
  const area = $("annoNote");
  if (!entryId || !area) return null;
  if (state.activeId && state.activeId !== entryId) return null;
  let note = area.value.replace(/\r\n/g, "\n");
  if (note.length > ANNO_NOTE_MAX) {
    note = note.slice(0, ANNO_NOTE_MAX);
    area.value = note;
  }
  const current = getAnnotation(entryId);
  const wantsStar = Boolean(note.trim()) && !current.starred;
  if (note === current.note && !wantsStar && !options.force) {
    state.annoDirty = false;
    updateNoteMeta(entryId, note);
    return current;
  }
  const saved = writeAnnotation(entryId, {
    note,
    starred: wantsStar ? true : current.starred,
  });
  state.annoDirty = false;
  syncHeartButton(entryId);
  updateNoteMeta(entryId, note);
  if (state.view === "calendar" || state.view === "list") renderList();
  if (!options.silent) {
    setHeartStatus(wantsStar ? "批注已保存，并已开启心标。" : "批注已保存。");
  } else if (wantsStar) {
    setHeartStatus("批注已保存，并已开启心标。");
  }
  return saved;
}

function flushAnnotationDraft() {
  window.clearTimeout(annoSaveTimer);
  annoSaveTimer = 0;
  if (!state.annoDirty) return;
  saveCurrentNote({ silent: true, force: true });
}

function scheduleNoteSave() {
  state.annoDirty = true;
  const area = $("annoNote");
  if (area) {
    if (area.value.length > ANNO_NOTE_MAX) area.value = area.value.slice(0, ANNO_NOTE_MAX);
    if (state.annoDraftId) updateNoteMeta(state.annoDraftId, area.value);
  }
  if (!state.autosave) return;
  window.clearTimeout(annoSaveTimer);
  annoSaveTimer = window.setTimeout(() => {
    saveCurrentNote({ silent: true });
  }, ANNO_DEBOUNCE_MS);
}

function annotationPanelHtml(entryId) {
  const anno = getAnnotation(entryId);
  const note = anno.note || "";
  return `<section class="anno-panel" aria-labelledby="annoTitle">
    <div class="anno-head">
      <h2 id="annoTitle">批注</h2>
      <span id="annoCount">${note.length} / ${ANNO_NOTE_MAX}</span>
    </div>
    <p class="anno-hint" id="annoHint"${isStarred(entryId) || !note.trim() ? " hidden" : ""}>保存批注时会同时开启心标，批注依附于心标/星标。</p>
    <textarea id="annoNote" maxlength="${ANNO_NOTE_MAX}" rows="5" placeholder="写下这篇的批注，可换行。">${escapeHtml(note)}</textarea>
    <div class="anno-meta">
      <span id="annoSaved">${anno.updatedAt ? `最近保存 ${escapeHtml(formatSavedAt(anno.updatedAt))}` : "尚未保存"}</span>
      <label class="anno-auto"><input type="checkbox" id="annoAutosave"${state.autosave ? " checked" : ""}> 停笔或失焦后自动保存</label>
    </div>
    <div class="anno-actions">
      <button type="button" class="primary" id="annoSave">保存批注</button>
      <button type="button" class="ghost" id="annoClear">清空批注</button>
    </div>
    <p class="anno-keys">快捷键：Ctrl / ⌘ + Enter 保存</p>
  </section>`;
}

function bindAnnotationPanel(entryId) {
  state.annoDraftId = entryId;
  state.annoDirty = false;
  const heart = $("heartBtn");
  const area = $("annoNote");
  if (heart) {
    heart.onclick = () => {
      flushAnnotationDraft();
      const next = !isStarred(entryId);
      if (!next && noteText(entryId).trim()) {
        if (!confirm("取消心标后，批注仍会保留。确定取消这篇的心标/星标吗？")) return;
      }
      writeAnnotation(entryId, { starred: next });
      syncHeartButton(entryId);
      setHeartStatus(next ? "已加入心标。" : "已取消心标。");
      renderList();
      updateNoteMeta(entryId, $("annoNote") ? $("annoNote").value : noteText(entryId));
    };
  }
  if (!area) return;
  area.addEventListener("input", scheduleNoteSave);
  area.addEventListener("blur", () => {
    if (state.autosave) saveCurrentNote({ silent: true });
  });
  area.addEventListener("keydown", (event) => {
    if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
      event.preventDefault();
      saveCurrentNote();
    }
  });
  const save = $("annoSave");
  const clear = $("annoClear");
  const autosave = $("annoAutosave");
  if (save) save.onclick = () => saveCurrentNote();
  if (clear) {
    clear.onclick = () => {
      area.value = "";
      saveCurrentNote({ force: true });
      setHeartStatus("批注已清空。");
    };
  }
  if (autosave) {
    autosave.onchange = () => {
      state.autosave = autosave.checked;
      saveAnnotationSettings();
      if (state.autosave && state.annoDirty) scheduleNoteSave();
    };
  }
}

function exportAnnotations() {
  flushAnnotationDraft();
  const payload = {
    version: 1,
    exportedAt: nowIso(),
    storageKey: ANNO_KEY,
    mergeHint: "导入时可选合并：同一 entryId 以较新的 updatedAt 为准。覆盖会替换当前全部标注。",
    annotations: state.annotations,
  };
  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `diary-annotations-${todayISO()}.json`;
  link.click();
  URL.revokeObjectURL(url);
}

function applyImportedAnnotations(incoming, mode) {
  const next = mode === "overwrite" ? {} : { ...state.annotations };
  Object.keys(incoming).forEach((id) => {
    const item = incoming[id];
    if (!item) return;
    if (mode === "overwrite") {
      next[id] = item;
      return;
    }
    const prev = next[id];
    if (!prev || String(item.updatedAt || "") >= String(prev.updatedAt || "")) next[id] = item;
  });
  state.annotations = next;
  persistAnnotations();
}

function importAnnotationsFromFile(file) {
  const reader = new FileReader();
  reader.onload = () => {
    try {
      const raw = JSON.parse(String(reader.result || ""));
      const source = raw && raw.annotations && typeof raw.annotations === "object" ? raw.annotations : raw;
      const incoming = {};
      if (Array.isArray(source)) {
        source.forEach((row) => {
          const item = normalizeAnnotation(row);
          if (item) incoming[item.entryId] = item;
        });
      } else if (source && typeof source === "object") {
        Object.keys(source).forEach((key) => {
          const item = normalizeAnnotation(source[key], key);
          if (item) incoming[item.entryId] = item;
        });
      }
      if (!Object.keys(incoming).length) {
        alert("这个文件里没有可用的标注。");
        return;
      }
      const merge = confirm("确定：合并导入，同一篇以较新的保存时间为准。\n取消：改为覆盖当前全部标注。");
      if (!merge && !confirm("覆盖会替换当前全部心标和批注，确定继续吗？")) return;
      applyImportedAnnotations(incoming, merge ? "merge" : "overwrite");
      const orphans = orphanAnnotationCount();
      renderList();
      if (state.activeId && state.entries.has(state.activeId)) openEntry(state.activeId, { keepScroll: true, route: "none" });
      alert(orphans ? `导入完成。有 ${orphans} 条标注找不到对应日记，已保留但不会显示在日历上。` : "导入完成。");
    } catch (_) {
      alert("导入失败，请确认文件是标注 JSON。");
    }
  };
  reader.readAsText(file);
}

function openEntryFromRoute() {
  if (applyingRoute) return;
  const id = entryIdFromHash();
  if (!id || id === state.activeId) return;
  if (state.catalog.some((entry) => entry.id === id)) openEntry(id, { route: "none" });
}

function visibleEntries() {
  let items = state.catalog.filter((entry) => !entry.pinned);
  if (state.query) {
    if (state.searchIds) items = items.filter((entry) => state.searchIds.has(entry.id));
    const needle = state.query.toLowerCase();
    return items.filter((entry) => (
      state.searchIds
        ? true
        : `${entry.title}\n${entry.excerpt}`.toLowerCase().includes(needle)
    ));
  }
  if (state.year !== "all") items = items.filter((entry) => entry.date.startsWith(state.year));
  return items;
}

function renderYears() {
  const years = [...new Set(datedEntries().map((entry) => entry.date.slice(0, 4)))].sort().reverse();
  const buttons = [`<button type="button" data-year="all"${state.year === "all" ? ' class="on"' : ""}>全部</button>`];
  for (const year of years) {
    buttons.push(`<button type="button" data-year="${year}"${state.year === year ? ' class="on"' : ""}>${year}</button>`);
  }
  $("years").innerHTML = buttons.join("");
  $("years").hidden = Boolean(state.query) || state.view === "calendar";
}

function entryButton(entry, showMonth) {
  const day = entry.pinned ? "框" : entry.date ? String(Number(entry.date.slice(8))) : "篇";
  const bits = [];
  if (entry.time) bits.push(entry.time);
  if (entry.images) bits.push(`${entry.images} 图`);
  const sub = showMonth && entry.date
    ? `<small class="ym">${Number(entry.date.slice(5, 7))}月</small>`
    : "";
  if (isStarred(entry.id)) bits.push("已心标");
  if (noteText(entry.id).trim()) bits.push("有批注");
  return `<button type="button" class="entry${entry.id === state.activeId ? " active" : ""}${isStarred(entry.id) ? " starred" : ""}" data-id="${escapeHtml(entry.id)}">
    <span class="day">${day}${sub}</span>
    <span>
      <span class="title">${isStarred(entry.id) ? '<span class="entry-heart" aria-hidden="true">♥</span>' : ""}${escapeHtml(entry.title)}</span>
      ${bits.length ? `<span class="meta-line">${escapeHtml(bits.join(" · "))}</span>` : ""}
    </span>
  </button>`;
}

function renderList() {
  const list = $("list");
  if (state.view === "calendar") {
    renderCalendar(list);
    return;
  }
  const pinned = state.query
    ? state.catalog.filter((entry) => entry.pinned && state.searchIds && state.searchIds.has(entry.id))
    : state.catalog.filter((entry) => entry.pinned);
  const items = visibleEntries();
  if (!pinned.length && !items.length) {
    list.innerHTML = `<div class="empty-note">${state.query ? "没有找到相关日记" : "这一年还没有日记"}</div>`;
    return;
  }
  const html = [];
  if (pinned.length && !state.query) {
    html.push(`<div class="pin-label">开篇</div>`);
    html.push(pinned.map((entry) => entryButton(entry, false)).join(""));
  }
  const showMonth = Boolean(state.query) || state.year === "all";
  let lastKey = "";
  for (const entry of items) {
    const key = entry.date ? entry.date.slice(0, 7) : "未注日期";
    if (key !== lastKey) {
      lastKey = key;
      const [year, month] = key.split("-");
      const label = state.year !== "all" && !state.query ? `${Number(month)}月` : `${year}年${Number(month)}月`;
      html.push(`<div class="month-label">${label}</div>`);
    }
    html.push(entryButton(entry, showMonth));
  }
  if (pinned.length && state.query) {
    html.unshift(pinned.map((entry) => entryButton(entry, false)).join(""));
  }
  list.innerHTML = html.join("");
}

function entriesOn(date) {
  return state.catalog.filter((entry) => entry.date === date);
}

function renderCalendar(list) {
  const first = new Date(state.calY, state.calM, 1);
  const start = (first.getDay() + 6) % 7;
  const days = new Date(state.calY, state.calM + 1, 0).getDate();
  const today = todayISO();
  const cells = [];
  for (let i = 0; i < start; i += 1) cells.push(`<span></span>`);
  for (let day = 1; day <= days; day += 1) {
    const date = `${state.calY}-${String(state.calM + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    const has = entriesOn(date).length > 0;
    const marks = dateMarks(date);
    const filteredOut = (state.calFilter === "starred" && !marks.starred) || (state.calFilter === "noted" && !marks.hasNote);
    const classes = ["day-cell"];
    if (has) classes.push("has");
    if (marks.starred) classes.push("starred");
    if (marks.hasNote) classes.push("noted");
    if (filteredOut) classes.push("dim");
    if (date === today) classes.push("today");
    if (date === state.calDate) classes.push("on");
    const tip = [];
    if (marks.starred) tip.push("已心标/星标");
    if (marks.notes.length) tip.push(`批注：${marks.notes.join("；")}`);
    const label = `${date}${tip.length ? "，" + tip.join("，") : ""}`;
    cells.push(`<button type="button" class="${classes.join(" ")}" data-date="${date}" title="${escapeHtml(tip.join(" · "))}" aria-label="${escapeHtml(label)}">${day}${marks.starred ? '<i class="day-mark" aria-hidden="true">♥</i>' : ""}</button>`);
  }
  const selected = entriesOn(state.calDate).filter((entry) => {
    if (state.calFilter === "starred") return isStarred(entry.id);
    if (state.calFilter === "noted") return Boolean(noteText(entry.id).trim());
    return true;
  });
  let extra = "";
  if (state.calDate && selected.length) {
    extra = `<div class="day-entries">${selected.map((entry) => {
      const summary = noteSummary(noteText(entry.id));
      return `<button type="button" data-id="${escapeHtml(entry.id)}" class="${entry.id === state.activeId ? "active" : ""}">${isStarred(entry.id) ? "♥ " : ""}${escapeHtml(entry.title)}${summary ? `<small>${escapeHtml(summary)}</small>` : ""}</button>`;
    }).join("")}</div>`;
  } else if (state.calDate && entriesOn(state.calDate).length) {
    extra = `<div class="cal-empty">这一天没有符合当前筛选的标注。</div>`;
  } else if (state.calDate) {
    extra = `<div class="cal-empty">${escapeHtml(formatMeta({ date: state.calDate }))}<br>这一天还没有日记<button type="button" id="writeThisDay">写这一天</button></div>`;
  }
  const orphans = orphanAnnotationCount();
  list.innerHTML = `<div class="calendar">
    <div class="cal-nav">
      <button type="button" id="calPrev" aria-label="上个月">‹</button>
      <strong>${state.calY}年${state.calM + 1}月</strong>
      <button type="button" id="calNext" aria-label="下个月">›</button>
    </div>
    <div class="cal-filters" role="group" aria-label="标注筛选">
      <button type="button" data-cal-filter="all"${state.calFilter === "all" ? ' class="on"' : ""}>全部</button>
      <button type="button" data-cal-filter="starred"${state.calFilter === "starred" ? ' class="on"' : ""}>仅看已标注</button>
      <button type="button" data-cal-filter="noted"${state.calFilter === "noted" ? ' class="on"' : ""}>仅看有批注</button>
    </div>
    <div class="weekdays">${"一二三四五六日".split("").map((day) => `<span>${day}</span>`).join("")}</div>
    <div class="days">${cells.join("")}</div>
    ${orphans ? `<p class="cal-orphan">有 ${orphans} 条残留标注找不到对应日记，已忽略显示。</p>` : ""}
    ${extra}
  </div>`;
  $("calPrev").onclick = () => shiftMonth(-1);
  $("calNext").onclick = () => shiftMonth(1);
  list.querySelectorAll("[data-cal-filter]").forEach((button) => {
    button.onclick = () => {
      state.calFilter = button.dataset.calFilter;
      renderList();
    };
  });
  const write = $("writeThisDay");
  if (write) write.onclick = () => openComposer(state.calDate);
}

function shiftMonth(delta) {
  const next = new Date(state.calY, state.calM + delta, 1);
  state.calY = next.getFullYear();
  state.calM = next.getMonth();
  renderList();
}

function setView(view) {
  state.view = view;
  $("viewList").classList.toggle("on", view === "list");
  $("viewCal").classList.toggle("on", view === "calendar");
  $("viewList").setAttribute("aria-selected", String(view === "list"));
  $("viewCal").setAttribute("aria-selected", String(view === "calendar"));
  if (view === "calendar") {
    const current = state.catalog.find((entry) => entry.id === state.activeId);
    if (current && current.date) {
      const [year, month, day] = current.date.split("-").map(Number);
      state.calY = year;
      state.calM = month - 1;
      state.calDate = current.date;
      void day;
    }
  }
  renderYears();
  renderList();
}

function articleHtml(entry) {
  const count = (entry.markdown.match(/!\[[^\]]*\]\(/g) || []).length;
  const bits = [formatMeta(entry)];
  if (count) bits.push(`${count} 张图`);
  const remove = entry.user
    ? `<button type="button" class="danger-text" id="deleteBtn">删除这篇</button>`
    : "";
  const anno = getAnnotation(entry.id);
  return `<article class="page" data-entry-id="${escapeHtml(entry.id)}">
    <div class="page-head">
      <div>
        <div class="eyebrow">${entry.pinned ? "开篇" : "深度日记"}</div>
        <h1>${escapeHtml(entry.title)}</h1>
        <div class="meta">${escapeHtml(bits.join("  ·  "))}</div>
      </div>
      <button type="button" class="heart-btn${anno.starred ? " on" : ""}" id="heartBtn" aria-pressed="${anno.starred ? "true" : "false"}" aria-label="${anno.starred ? "取消心标（星标/收藏）" : "加入心标（星标/收藏）"}">
        <span data-heart-icon aria-hidden="true">${anno.starred ? "♥" : "♡"}</span>
        <span data-heart-label>${anno.starred ? "已心标" : "心标"}</span>
      </button>
    </div>
    <p class="heart-status" id="heartStatus" role="status" aria-live="polite"></p>
    <div class="article">${renderMarkdown(entry.markdown)}</div>
    <div class="endmark">完</div>
    ${annotationPanelHtml(entry.id)}
    ${remove}
  </article>`;
}

async function openEntry(id, options = {}) {
  if (state.annoDraftId && state.annoDraftId !== id) flushAnnotationDraft();
  else if (state.activeId && state.activeId !== id) flushAnnotationDraft();
  state.activeId = id;
  if (options.route !== "none") writeEntryHash(id, options.route || "push");
  try {
    localStorage.setItem("diary-last", id);
  } catch (_) {
    /* ignore */
  }
  const known = state.catalog.find((entry) => entry.id === id);
  $("crumb").textContent = known ? `${known.date ? formatMeta(known) + "  " : ""}${known.title}` : "深度日记";
  document.title = known ? `${known.title} · 深度日记` : "炼药师的财经世界 · 深度日记";
  if (state.view === "list") markActive(id);
  else renderList();
  const reader = $("reader");
  if (!options.keepScroll) reader.scrollTop = 0;
  const entry = state.entries.get(id);
  if (!entry) {
    reader.innerHTML = `<p class="loading">这一篇没有找到。</p>`;
    return;
  }
  reader.innerHTML = articleHtml(entry);
  reader.scrollTop = 0;
  bindGallery(reader);
  bindAnnotationPanel(entry.id);
  const remove = $("deleteBtn");
  if (remove) {
    remove.onclick = async () => {
      if (!confirm("删除这篇新写的日记？原来的日记不会受影响。")) return;
      try {
        await removeUserEntry(id);
      } catch (_) {
        alert("没有删掉");
        return;
      }
      state.entries.delete(id);
      state.searchText.delete(id);
      rebuildCatalog();
      renderYears();
      renderList();
      const next = datedEntries()[0];
      if (next) openEntry(next.id, { route: "replace" });
      else {
        state.activeId = null;
        reader.innerHTML = `<p class="loading">目录空了。</p>`;
      }
    };
  }
  if (window.innerWidth <= 860) closeSidebar();
}

function markActive(id) {
  document.querySelectorAll(".entry.active, .day-entries button.active").forEach((node) => {
    node.classList.remove("active");
  });
  const node = document.querySelector(`.entry[data-id="${CSS.escape(id)}"]`);
  if (node) {
    node.classList.add("active");
    node.scrollIntoView({ block: "nearest" });
  }
}

function bindGallery(root) {
  const images = [...root.querySelectorAll("img")];
  images.forEach((image, index) => {
    image.addEventListener("click", () => openLightbox(images, index));
  });
}

function openLightbox(images, index) {
  state.gallery = images.map((image) => ({ src: image.currentSrc || image.src, alt: image.alt || "" }));
  state.galleryIndex = index;
  showSlide();
  $("lightbox").hidden = false;
}

function showSlide() {
  const slide = state.gallery[state.galleryIndex];
  if (!slide) return;
  $("lbImg").src = slide.src;
  $("lbImg").alt = slide.alt;
  $("lbCount").textContent = `${state.galleryIndex + 1} / ${state.gallery.length}`;
  const single = state.gallery.length < 2;
  $("lbPrev").hidden = single;
  $("lbNext").hidden = single;
}

function closeLightbox() {
  $("lightbox").hidden = true;
  $("lbImg").removeAttribute("src");
}

function shiftSlide(delta) {
  if (state.gallery.length < 2) return;
  state.galleryIndex = (state.galleryIndex + delta + state.gallery.length) % state.gallery.length;
  showSlide();
}

function openSidebar() {
  $("sidebar").classList.add("open");
  $("scrim").hidden = false;
}
function closeSidebar() {
  $("sidebar").classList.remove("open");
  $("scrim").hidden = true;
}

function openComposer(date) {
  $("entryForm").reset();
  $("fieldDate").value = date || todayISO();
  $("formError").hidden = true;
  clearPreviews();
  $("modal").hidden = false;
  $("fieldTitle").focus();
  closeSidebar();
}

function closeComposer() {
  $("modal").hidden = true;
  clearPreviews();
}

function clearPreviews() {
  previewUrls.forEach((url) => URL.revokeObjectURL(url));
  previewUrls = [];
  $("previews").innerHTML = "";
}

function showPreviews(files) {
  clearPreviews();
  const box = $("previews");
  for (const file of files) {
    if (!file.type.startsWith("image/") && !/\.heic$/i.test(file.name)) continue;
    const url = URL.createObjectURL(file);
    previewUrls.push(url);
    const image = document.createElement("img");
    image.src = url;
    image.alt = file.name;
    box.appendChild(image);
  }
}

function refreshSearch(query) {
  searchToken += 1;
  if (!query) {
    state.searchIds = null;
  } else {
    const tokens = query.toLowerCase().split(/\s+/).filter(Boolean);
    const ids = [];
    for (const [id, haystack] of state.searchText) {
      if (tokens.every((token) => haystack.includes(token))) ids.push(id);
    }
    state.searchIds = new Set(ids);
  }
  renderYears();
  renderList();
}

function selectDate(date) {
  flushAnnotationDraft();
  state.calDate = date;
  const items = entriesOn(date);
  renderList();
  if (items.length) openEntry(items[0].id);
  else {
    state.annoDraftId = null;
    state.annoDirty = false;
    state.activeId = null;
    $("crumb").textContent = formatMeta({ date });
    document.title = `${formatMeta({ date })} · 深度日记`;
    $("reader").innerHTML = `<div class="empty-day">
      <div class="eyebrow">这一天</div>
      <h2>还没有日记</h2>
      <button type="button" class="primary" id="writeEmpty">写这一天</button>
    </div>`;
    $("writeEmpty").onclick = () => openComposer(date);
    renderList();
  }
}

async function init() {
  const source = Array.isArray(window.DIARY) ? window.DIARY : [];
  if (!source.length) {
    $("reader").innerHTML = `<p class="loading">日记内容没有载入。请打开这个文件夹里的 index.html。</p>`;
    return;
  }
  source.forEach(rememberEntry);
  (await loadUserEntries()).forEach(rememberEntry);
  rebuildCatalog();
  loadAnnotationSettings();
  loadAnnotations();
  const dated = datedEntries();
  let initial = entryIdFromHash();
  if (!state.catalog.some((entry) => entry.id === initial)) {
    initial = null;
    try {
      initial = localStorage.getItem("diary-last");
    } catch (_) {
      initial = null;
    }
  }
  if (!state.catalog.some((entry) => entry.id === initial)) initial = dated[0] && dated[0].id;
  const opening = state.catalog.find((entry) => entry.id === initial);
  state.year = opening && opening.date ? opening.date.slice(0, 4) : (dated[0] ? dated[0].date.slice(0, 4) : "all");
  renderYears();
  renderList();
  if (initial) openEntry(initial, { route: "replace" });
}

$("years").addEventListener("click", (event) => {
  const button = event.target.closest("button[data-year]");
  if (!button) return;
  state.year = button.dataset.year;
  renderYears();
  renderList();
});

$("list").addEventListener("click", (event) => {
  const dateButton = event.target.closest("button[data-date]");
  if (dateButton) {
    selectDate(dateButton.dataset.date);
    return;
  }
  const entryButtonNode = event.target.closest("button[data-id]");
  if (entryButtonNode) openEntry(entryButtonNode.dataset.id);
});

$("reader").addEventListener("click", (event) => {
  const link = event.target.closest("a[data-entry-id]");
  if (!link) return;
  event.preventDefault();
  const id = link.dataset.entryId;
  if (id && state.catalog.some((entry) => entry.id === id)) openEntry(id);
});

$("viewList").onclick = () => setView("list");
$("viewCal").onclick = () => setView("calendar");
$("exportAnno").onclick = exportAnnotations;
$("importAnno").onclick = () => $("importAnnoFile").click();
$("importAnnoFile").addEventListener("change", () => {
  const file = $("importAnnoFile").files && $("importAnnoFile").files[0];
  $("importAnnoFile").value = "";
  if (file) importAnnotationsFromFile(file);
});
window.addEventListener("hashchange", openEntryFromRoute);
window.addEventListener("popstate", openEntryFromRoute);
window.addEventListener("pagehide", flushAnnotationDraft);
window.addEventListener("beforeunload", flushAnnotationDraft);
$("composeBtn").onclick = () => openComposer();
$("composeSide").onclick = () => openComposer();
$("menuBtn").onclick = openSidebar;
$("scrim").onclick = closeSidebar;

let searchTimer = 0;
$("search").addEventListener("input", () => {
  state.query = $("search").value.trim();
  window.clearTimeout(searchTimer);
  searchTimer = window.setTimeout(() => refreshSearch(state.query), 180);
});

$("entryForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const error = $("formError");
  error.hidden = true;
  const body = $("fieldBody").value.trim();
  const title = $("fieldTitle").value.trim();
  const files = $("fieldImages").files;
  if (!body && !title && !files.length) {
    error.textContent = "写一点文字，或加一张图片。";
    error.hidden = false;
    return;
  }
  if (files.length > 20) {
    error.textContent = "一次最多 20 张图片。";
    error.hidden = false;
    return;
  }
  const save = $("saveBtn");
  save.disabled = true;
  save.textContent = "保存中…";
  try {
    const images = [];
    for (const file of files) {
      if (!/^image\/(jpeg|png|gif|webp)$/.test(file.type)) {
        throw new Error("请使用 jpg、png、gif 或 webp 图片");
      }
      const url = await readAsDataURL(file);
      images.push(`![](${url})`);
    }
    const date = $("fieldDate").value;
    const entry = {
      id: `u-${date.replace(/-/g, "")}-${Date.now().toString(36)}`,
      date,
      time: $("fieldTime").value || "",
      title: deriveTitle(title, body),
      markdown: [body, ...images].filter(Boolean).join("\n\n"),
      pinned: false,
      seq: -Math.floor(Date.now() / 1000),
      user: true,
    };
    await saveUserEntry(entry);
    rememberEntry(entry);
    rebuildCatalog();
    state.query = "";
    $("search").value = "";
    state.searchIds = null;
    state.year = entry.date.slice(0, 4);
    closeComposer();
    setView("list");
    renderYears();
    renderList();
    openEntry(entry.id);
  } catch (err) {
    error.textContent = err && err.name === "QuotaExceededError"
      ? "图片太大，浏览器存不下。可以少传几张。"
      : (err.message || "没有保存");
    error.hidden = false;
  } finally {
    save.disabled = false;
    save.textContent = "保存";
  }
});

$("fieldImages").addEventListener("change", () => showPreviews($("fieldImages").files));
const drop = $("drop");
["dragenter", "dragover"].forEach((name) => {
  drop.addEventListener(name, (event) => {
    event.preventDefault();
    drop.classList.add("over");
  });
});
["dragleave", "drop"].forEach((name) => {
  drop.addEventListener(name, (event) => {
    event.preventDefault();
    drop.classList.remove("over");
  });
});
drop.addEventListener("drop", (event) => {
  const files = event.dataTransfer.files;
  if (!files || !files.length) return;
  const transfer = new DataTransfer();
  for (const file of files) transfer.items.add(file);
  $("fieldImages").files = transfer.files;
  showPreviews(transfer.files);
});

document.querySelectorAll("[data-close]").forEach((node) => {
  node.addEventListener("click", closeComposer);
});

$("lbClose").onclick = closeLightbox;
$("lbPrev").onclick = () => shiftSlide(-1);
$("lbNext").onclick = () => shiftSlide(1);
$("lightbox").addEventListener("click", (event) => {
  if (event.target === $("lightbox")) closeLightbox();
});

document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    if (!$("lightbox").hidden) closeLightbox();
    else if (!$("modal").hidden) closeComposer();
    else closeSidebar();
    return;
  }
  if (!$("lightbox").hidden && event.key === "ArrowRight") shiftSlide(1);
  if (!$("lightbox").hidden && event.key === "ArrowLeft") shiftSlide(-1);
});

init().catch(() => {
  $("reader").innerHTML = `<p class="loading">这一页没有打开。请直接双击文件夹里的 index.html。</p>`;
});
