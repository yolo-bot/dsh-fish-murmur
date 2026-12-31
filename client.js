/**
 * dsh-fish-murmur — 浏览器半边（v0.5.5：上报当前可见会话，宿主只给它生成；独立接管状态栏 + 炫彩渐变文字 + 可调字号）
 *
 * 1) 轮询宿主半边提供的 `GET /plugins/dsh-fish-murmur/murmurs.json`，拿到「每个会话各自的
 *    碎碎念」表和当前活跃会话。当前会话正在运行、页面里出现宿主运行状态行
 *    `[data-chat-running]` 时，直接把这条行接管过来：保留宿主原生的鲸鱼尾巴（`runningIcon`）
 *    和读屏公告，隐藏宿主自己的 `runningText` 文案，在 `runningContent` 末尾挂上自己的
 *    `span.dsh-fm-text` 显示该会话的碎碎念；多句之间每 7 秒轮换，新一批到达时从第一句重新开始。
 *    还没生成出第一句时显示占位句，避免残留上一个对话的文案。
 *    炫彩渐变是可选项（默认开）：纯 CSS 的 linear-gradient + background-clip:text + 背景位移动画，
 *    配色跟随宿主深浅色主题（body[data-ds-dark-theme]）自动切换；关掉后文字沿用宿主原生深潜蓝。
 *    字号默认跟随 DSH 正文文字大小（--dsh-content-font-size，通常 14px），也可在设置页手动指定 10–24px。
 *    宿主设置 enabled=false 时立即放手（撤掉自己的节点和类名），状态行回到 DSH 原生文案。
 *    可选兼容：若机器上同时启用了 dsh-status-rotator，插件开启期间宿主半边会清空它的词库包，
 *    这里再用 CSS 把它的状态行藏掉，避免一条行里出现两段文字；没装时完全独立工作。
 *
 * 2) 在对话输入框工具栏（conversation.input.left 槽位）挂一个「鲸鱼尾巴」图标按钮，一点即切换
 *    碎碎念开/关（PUT settings.json { enabled }）；开关状态跟随宿主轮询结果实时同步。
 *
 * 3) 在 DSH 设置面板注册「大肥鱼碎碎念」设置页（settings.section 槽位）：
 *    开关 / 生成频率 / 每次条数 / 风格 / 项目相关占比 / 自定义风格描述 / 模型 / 推理强度 /
 *    炫彩渐变与流动速度 / Token 用量面板。读写宿主 `GET|PUT /plugins/dsh-fish-murmur/settings.json`。
 */
window.__ModuleLoader__.load({
  id: "dsh-fish-murmur",
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });

    const react = require("react");
    const h = react.createElement;

    const name = "fish-murmur";
    const inject = ["slots"];

    const ENDPOINT = "/plugins/dsh-fish-murmur/murmurs.json";
    const SETTINGS_URL = "/plugins/dsh-fish-murmur/settings.json";
    const REPORT_PATH = "/plugins/dsh-fish-murmur/report";
    const POLL_MS = 1500;
    /** 当前会话还没有碎碎念（刚开新对话/正在生成第一拍）时的占位，避免残留上一个对话的文案 */
    const PENDING_LINE = "大肥鱼正在翻这个对话的本子…";

    function log(...args) {
      try { console.log("[fish-murmur]", ...args) } catch { /* ignore */ }
    }

    function report(event, extra) {
      try {
        const params = new URLSearchParams(Object.assign({ e: event }, extra || {}));
        fetch(REPORT_PATH + "?" + params.toString(), { cache: "no-store", credentials: "same-origin", keepalive: true }).catch(() => {});
      } catch { /* ignore */ }
    }

    function visible(el) {
      try {
        if (!el || !el.isConnected) return false;
        if (el.getClientRects && el.getClientRects().length > 0) return true;
        const style = window.getComputedStyle ? window.getComputedStyle(el) : null;
        return !!style && style.display !== "none" && style.visibility !== "hidden";
      } catch { return false }
    }

    function currentSessionId() {
      try {
        const els = document.querySelectorAll("[data-conversation-session]");
        for (const el of els) {
          const id = el.getAttribute("data-conversation-session");
          if (id && visible(el)) return id;
        }
        for (const el of els) {
          const id = el.getAttribute("data-conversation-session");
          if (id) return id;
        }
      } catch { /* ignore */ }
      try {
        const raw = localStorage.getItem("dsh.sessions.current");
        if (raw) {
          const parsed = JSON.parse(raw);
          const id = parsed && (parsed.sessionId || parsed.id);
          if (typeof id === "string" && id) return id;
        }
      } catch { /* ignore */ }
      try {
        const el = document.querySelector("[data-sidebar-right-session]");
        const id = el && el.getAttribute("data-sidebar-right-session");
        if (id) return id;
      } catch { /* ignore */ }
      return null;
    }

    /**
     * 页面此刻真正呈现给老大的会话：页面必须可见，且会话区确实渲染在 DOM 里。
     * 和 currentSessionId 不同，这里不用 localStorage 兜底——设置页、窗口最小化、页面隐藏都算「没人在看」。
     */
    function visibleSessionId() {
      try {
        if (document.visibilityState !== "visible") return "";
        for (const el of document.querySelectorAll("[data-conversation-session]")) {
          const id = el.getAttribute("data-conversation-session");
          if (id && visible(el)) return id;
        }
      } catch { /* ignore */ }
      return "";
    }

    // ══ 设置页：大肥鱼碎碎念 ══
    const S = {
      wrap: { display: "flex", flexDirection: "column", gap: "16px", padding: "4px 0 12px", maxWidth: "640px", fontSize: "13px", lineHeight: 1.6 },
      h: { fontSize: "16px", fontWeight: 600, margin: 0 },
      hint: { opacity: 0.7, margin: 0, fontSize: "12px" },
      row: { display: "flex", flexDirection: "column", gap: "6px" },
      label: { fontWeight: 600, display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px" },
      value: { fontWeight: 500, opacity: 0.85, fontVariantNumeric: "tabular-nums" },
      range: { width: "100%" },
      select: { padding: "6px 8px", borderRadius: "6px", maxWidth: "320px" },
      textarea: { width: "100%", boxSizing: "border-box", padding: "6px 8px", borderRadius: "6px", fontFamily: "inherit", fontSize: "12px", resize: "vertical" },
      checkLabel: { display: "flex", alignItems: "center", gap: "8px", fontWeight: 600, cursor: "pointer" },
      btns: { display: "flex", alignItems: "center", gap: "10px", flexWrap: "wrap" },
      btn: { padding: "6px 14px", borderRadius: "6px", border: "1px solid rgba(128,128,128,.45)", background: "transparent", color: "inherit", cursor: "pointer", fontSize: "13px" },
      primary: { padding: "6px 16px", borderRadius: "6px", border: "none", background: "#3b82f6", color: "#fff", cursor: "pointer", fontSize: "13px", fontWeight: 600 },
      error: { color: "#ef4444", margin: 0, fontSize: "12px" },
      ok: { color: "#22c55e", margin: 0, fontSize: "12px" },
    };

    // ── Token 用量面板样式（统计卡片 + 按天/按对话表格） ──
    const U = {
      box: { display: "flex", flexDirection: "column", gap: "10px", padding: "12px", borderRadius: "8px", border: "1px solid rgba(128,128,128,.28)", background: "rgba(128,128,128,.06)" },
      head: { display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: "8px", flexWrap: "wrap" },
      title: { fontWeight: 600, fontSize: "13px" },
      sub: { fontSize: "11px", opacity: 0.65 },
      cards: { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(128px, 1fr))", gap: "8px" },
      card: { padding: "8px 10px", borderRadius: "6px", background: "rgba(128,128,128,.10)", display: "flex", flexDirection: "column", gap: "2px", minWidth: 0 },
      cardLabel: { fontSize: "11px", opacity: 0.68 },
      cardValue: { fontSize: "16px", fontWeight: 600, fontVariantNumeric: "tabular-nums", lineHeight: 1.3 },
      cardSub: { fontSize: "11px", opacity: 0.6, fontVariantNumeric: "tabular-nums", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" },
      tabs: { display: "flex", alignItems: "center", gap: "4px", borderBottom: "1px solid rgba(128,128,128,.25)" },
      tab: { padding: "5px 12px", border: "none", background: "transparent", color: "inherit", cursor: "pointer", fontSize: "12px", fontWeight: 500, opacity: 0.65, borderBottom: "2px solid transparent", marginBottom: "-1px" },
      tabActive: { padding: "5px 12px", border: "none", background: "transparent", color: "inherit", cursor: "pointer", fontSize: "12px", fontWeight: 600, opacity: 1, borderBottom: "2px solid #3b82f6", marginBottom: "-1px" },
      tabSpacer: { flex: 1 },
      linkBtn: { border: "none", background: "transparent", color: "inherit", opacity: 0.7, cursor: "pointer", fontSize: "11px", padding: "2px 4px", textDecoration: "underline" },
      tableWrap: { maxHeight: "220px", overflowY: "auto", overflowX: "auto", borderRadius: "4px" },
      table: { width: "100%", borderCollapse: "collapse", fontSize: "12px" },
      th: { textAlign: "right", fontWeight: 600, opacity: 0.65, padding: "4px 6px", whiteSpace: "nowrap", borderBottom: "1px solid rgba(128,128,128,.22)" },
      thLeft: { textAlign: "left", fontWeight: 600, opacity: 0.65, padding: "4px 6px", whiteSpace: "nowrap", borderBottom: "1px solid rgba(128,128,128,.22)" },
      td: { textAlign: "right", padding: "4px 6px", whiteSpace: "nowrap", fontVariantNumeric: "tabular-nums", borderBottom: "1px solid rgba(128,128,128,.12)" },
      tdLeft: { textAlign: "left", padding: "4px 6px", whiteSpace: "nowrap", borderBottom: "1px solid rgba(128,128,128,.12)", maxWidth: "190px", overflow: "hidden", textOverflow: "ellipsis" },
      badge: { display: "inline-block", marginLeft: "6px", padding: "0 5px", borderRadius: "999px", fontSize: "10px", fontWeight: 600, background: "rgba(59,130,246,.18)", color: "#60a5fa", verticalAlign: "middle" },
      empty: { fontSize: "12px", opacity: 0.65, margin: 0, padding: "8px 0" },
    };

    function fmtNum(n) {
      const v = Number(n || 0);
      return Number.isFinite(v) ? v.toLocaleString("en-US") : "0";
    }

    function shortId(id) {
      const s = String(id || "");
      const bare = s.replace(/^session-/, "");
      return bare.length > 12 ? bare.slice(0, 12) + "…" : bare;
    }

    function fmtWhen(iso) {
      if (!iso) return "-";
      const d = new Date(iso);
      if (Number.isNaN(d.getTime())) return "-";
      const pad = (x) => String(x).padStart(2, "0");
      return pad(d.getMonth() + 1) + "-" + pad(d.getDate()) + " " + pad(d.getHours()) + ":" + pad(d.getMinutes());
    }

    /** Token 用量面板：总计卡片 + 「按天」「按对话」两个表格页签 */
    function UsageSection(props) {
      const usage = props.usage;
      const currentId = currentSessionId();
      const [tab, setTab] = react.useState("day");
      if (!usage) return null;
      const days = Object.entries(usage.byDay || {})
        .map(([day, b]) => Object.assign({ day }, b || {}))
        .sort((a, b) => (a.day < b.day ? 1 : -1));
      const sessions = Object.entries(usage.bySession || {})
        .map(([id, s]) => Object.assign({ id }, s || {}))
        .sort((a, b) => {
          const ta = Date.parse(a.lastAt || "") || 0;
          const tb = Date.parse(b.lastAt || "") || 0;
          return tb - ta || (Number(b.totalTokens) || 0) - (Number(a.totalTokens) || 0);
        });
      const inRaw = Number(usage.inputTokens) || 0;
      const cacheRead = Number(usage.cacheReadTokens) || 0;
      const outRaw = Number(usage.outputTokens) || 0;
      const reason = Number(usage.reasoningTokens) || 0;
      const totalAll = Number(usage.totalTokens) || (inRaw + cacheRead + outRaw);
      const inputAll = inRaw + cacheRead + (Number(usage.cacheWriteTokens) || 0);
      const avg = usage.calls > 0 ? Math.round(totalAll / usage.calls) : 0;
      const last = usage.last || null;
      const lastModel = last && last.route ? String(last.route).split("/").pop() : "";
      const sinceText = usage.since ? fmtWhen(usage.since) : "";

      const dayRows = days.map(d => h("tr", { key: d.day },
        h("td", { style: U.tdLeft }, d.day),
        h("td", { style: U.td }, fmtNum(d.calls)),
        h("td", { style: U.td }, fmtNum(Number(d.inputTokens) + Number(d.cacheReadTokens))),
        h("td", { style: U.td }, fmtNum(d.cacheReadTokens)),
        h("td", { style: U.td }, fmtNum(d.outputTokens)),
        h("td", { style: U.td }, fmtNum(d.totalTokens))
      ));

      const sessionRows = sessions.map(s => {
        const isCurrent = !!currentId && s.id === currentId;
        const label = s.label || shortId(s.id);
        return h("tr", { key: s.id, title: s.id + (s.firstAt ? " · 始于 " + fmtWhen(s.firstAt) : "") },
          h("td", { style: U.tdLeft },
            label,
            isCurrent ? h("span", { style: U.badge }, "当前") : null
          ),
          h("td", { style: U.td }, fmtNum(s.calls)),
          h("td", { style: U.td }, fmtNum(Number(s.inputTokens) + Number(s.cacheReadTokens))),
          h("td", { style: U.td }, fmtNum(s.outputTokens)),
          h("td", { style: U.td }, fmtNum(s.totalTokens)),
          h("td", { style: U.td }, fmtWhen(s.lastAt))
        );
      });

      return h("div", { style: U.box },
        h("div", { style: U.head },
          h("span", { style: U.title }, "Token 用量"),
          h("span", { style: U.sub },
            (sinceText ? "自 " + sinceText + " 起 · " : "")
            + (lastModel ? "最近模型 " + lastModel + (last.effort ? "（推理强度 " + last.effort + "）" : "") : "尚未调用")
          )
        ),
        h("div", { style: U.cards },
          h("div", { style: U.card },
            h("span", { style: U.cardLabel }, "累计调用"),
            h("span", { style: U.cardValue }, fmtNum(usage.calls) + " 次"),
            h("span", { style: U.cardSub }, "平均 " + fmtNum(avg) + " tokens/次" + (usage.failed > 0 ? " · 失败 " + fmtNum(usage.failed) + " 次" : ""))
          ),
          h("div", { style: U.card },
            h("span", { style: U.cardLabel }, "输入 tokens"),
            h("span", { style: U.cardValue }, fmtNum(inputAll)),
            h("span", { style: U.cardSub }, "其中缓存命中 " + fmtNum(cacheRead))
          ),
          h("div", { style: U.card },
            h("span", { style: U.cardLabel }, "输出 tokens"),
            h("span", { style: U.cardValue }, fmtNum(outRaw)),
            h("span", { style: U.cardSub }, reason > 0 ? "其中思考 " + fmtNum(reason) : "含短句与思考")
          ),
          h("div", { style: U.card },
            h("span", { style: U.cardLabel }, "合计 tokens"),
            h("span", { style: U.cardValue }, fmtNum(totalAll)),
            h("span", { style: U.cardSub }, usage.calls > 0 ? "约 " + fmtNum(Math.round(totalAll / Math.max(1, usage.calls) * 10) / 10) + " / 次" : "暂无数据")
          )
        ),
        h("div", { style: U.tabs },
          h("button", { type: "button", style: tab === "day" ? U.tabActive : U.tab, onClick: () => setTab("day") }, "按天（" + days.length + "）"),
          h("button", { type: "button", style: tab === "session" ? U.tabActive : U.tab, onClick: () => setTab("session") }, "按对话（" + sessions.length + "）"),
          h("span", { style: U.tabSpacer }),
          h("button", { type: "button", style: U.linkBtn, onClick: () => { if (typeof props.onRefresh === "function") props.onRefresh(); } }, "刷新统计")
        ),
        tab === "day"
          ? (days.length === 0
            ? h("p", { style: U.empty }, "还没有用量数据。回合运行期间插件调用辅助模型后，这里会按天累计。")
            : h("div", { style: U.tableWrap },
              h("table", { style: U.table },
                h("thead", null, h("tr", null,
                  h("th", { style: U.thLeft }, "日期"),
                  h("th", { style: U.th }, "调用"),
                  h("th", { style: U.th }, "输入"),
                  h("th", { style: U.th }, "缓存命中"),
                  h("th", { style: U.th }, "输出"),
                  h("th", { style: U.th }, "合计")
                )),
                h("tbody", null, ...dayRows)
              )))
          : (sessions.length === 0
            ? h("p", { style: U.empty }, "还没有分对话数据。")
            : h("div", { style: U.tableWrap },
              h("table", { style: U.table },
                h("thead", null, h("tr", null,
                  h("th", { style: U.thLeft }, "对话"),
                  h("th", { style: U.th }, "调用"),
                  h("th", { style: U.th }, "输入"),
                  h("th", { style: U.th }, "输出"),
                  h("th", { style: U.th }, "合计"),
                  h("th", { style: U.th }, "最近")
                )),
                h("tbody", null, ...sessionRows)
              ))),
        h("p", { style: S.hint }, "只统计本插件调用辅助模型的用量（来自模型返回的 usage）；输入 = 未命中缓存 + 缓存命中；按天按本地日期归档，按对话以最近一次使用倒序。")
      );
    }

    function sameConfig(a, b) {
      if (!a || !b) return false;
      const keys = ["enabled", "visibleOnly", "intervalMs", "batchSize", "style", "projectRatio", "stylePrompt", "reasoningEffort", "gradient", "gradientSpeed", "fontSize"];
      for (const key of keys) {
        if (a[key] !== b[key]) return false;
      }
      if (JSON.stringify(a.model || "auxiliary") !== JSON.stringify(b.model || "auxiliary")) return false;
      return true;
    }

    function FishMurmurSettingsPanel() {
      const [data, setData] = react.useState(null);
      const [draft, setDraft] = react.useState(null);
      const [busy, setBusy] = react.useState(false);
      const [saved, setSaved] = react.useState(false);
      const [error, setError] = react.useState("");
      const savedTimer = react.useRef(null);

      const load = react.useCallback(async () => {
        try {
          setError("");
          const res = await fetch(SETTINGS_URL, { cache: "no-store", credentials: "same-origin" });
          const json = await res.json().catch(() => null);
          if (!res.ok || !json || !json.ok) throw new Error((json && json.error) || ("HTTP " + res.status));
          setData(json);
          setDraft({ ...json.config });
        } catch (e) { setError(String(e && e.message ? e.message : e)); }
      }, []);

      react.useEffect(() => {
        void load();
        return () => { if (savedTimer.current) clearTimeout(savedTimer.current); };
      }, [load]);

      const save = react.useCallback(async () => {
        if (!draft || busy) return;
        try {
          setBusy(true); setError(""); setSaved(false);
          const res = await fetch(SETTINGS_URL, {
            method: "PUT",
            credentials: "same-origin",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(draft),
          });
          const json = await res.json().catch(() => null);
          if (!res.ok || !json || !json.ok) throw new Error((json && json.error) || ("HTTP " + res.status));
          setData(prev => Object.assign({}, prev || {}, { config: json.config }));
          setDraft({ ...json.config });
          setSaved(true);
          if (savedTimer.current) clearTimeout(savedTimer.current);
          savedTimer.current = setTimeout(() => setSaved(false), 3000);
        } catch (e) { setError(String(e && e.message ? e.message : e)); }
        finally { setBusy(false); }
      }, [draft, busy]);

      const patch = (part) => setDraft(prev => (prev ? Object.assign({}, prev, part) : prev));

      if (!data || !draft) {
        return h("div", { style: S.wrap },
          h("h3", { style: S.h }, "大肥鱼碎碎念"),
          h("p", { style: S.hint }, error ? ("读取设置失败：" + error) : "正在读取设置…"),
          error ? h("div", null, h("button", { type: "button", style: S.btn, onClick: () => void load() }, "重试")) : null
        );
      }

      const styles = Array.isArray(data.styles) ? data.styles : [];
      const currentStyle = styles.find(s => s.id === draft.style) || styles[0] || { id: draft.style, label: draft.style, desc: "" };
      const models = Array.isArray(data.models) ? data.models : [];
      const auxTarget = data.auxiliary && data.auxiliary.provider && data.auxiliary.model ? data.auxiliary : null;
      const modelValue = draft.model === "auxiliary" || !draft.model ? "auxiliary" : (draft.model.provider + "|" + draft.model.model);
      const target = draft.model === "auxiliary" || !draft.model ? auxTarget : draft.model;
      const catalogEntry = target ? models.find(m => m.provider === target.provider && m.model === target.model) : null;
      const efforts = catalogEntry && Array.isArray(catalogEntry.efforts) ? catalogEntry.efforts : [];
      const effortValue = draft.reasoningEffort || "";
      const effortKnown = effortValue === "" || efforts.some(e => e.id === effortValue);
      const last = data.usage && data.usage.last ? data.usage.last : null;
      const decodeModel = (v) => {
        if (v === "auxiliary") return "auxiliary";
        const i = v.indexOf("|");
        return i > 0 ? { provider: v.slice(0, i), model: v.slice(i + 1) } : "auxiliary";
      };
      const pickModel = (v) => {
        const nextModel = decodeModel(v);
        const nextTarget = nextModel === "auxiliary" ? auxTarget : nextModel;
        const entry = nextTarget ? models.find(m => m.provider === nextTarget.provider && m.model === nextTarget.model) : null;
        const nextEfforts = entry && Array.isArray(entry.efforts) ? entry.efforts : [];
        const keep = nextEfforts.some(e => e.id === draft.reasoningEffort);
        patch({ model: nextModel, reasoningEffort: keep ? draft.reasoningEffort : "" });
      };
      const effortLabel = (e) => {
        const names = { off: "关闭推理", minimal: "极低", low: "低", medium: "中", high: "高", xhigh: "超高", max: "最高" };
        const zh = names[e.id] || e.name || e.id;
        return zh + "（" + e.id + "）";
      };
      const seconds = Math.round(draft.intervalMs / 1000);
      const dirty = !sameConfig(data.config, draft);
      return h("div", { style: S.wrap },
        h("div", null,
          h("h3", { style: S.h }, "大肥鱼碎碎念"),
          h("p", { style: S.hint }, "状态栏里大肥鱼边干活边嘀咕的短句。每个对话各说各的；保存后立即生效，不用重启。")
        ),
        h(UsageSection, { usage: data.usage, onRefresh: () => { setSaved(false); setError(""); void load(); } }),
        h("div", { style: S.row },
          h("label", { style: S.checkLabel },
            h("input", { type: "checkbox", checked: !!draft.enabled, onChange: e => patch({ enabled: e.target.checked }) }),
            h("span", null, "启用碎碎念")
          ),
          h("p", { style: S.hint }, draft.enabled ? "正在运行：状态栏显示大肥鱼现写的碎碎念（输入框工具栏的小鱼图标也能随时开关）。" : "已关闭：状态栏交回 DSH 原生文案（或你装的其他状态栏插件）。")
        ),
        h("div", { style: S.row },
          h("label", { style: S.checkLabel },
            h("input", { type: "checkbox", checked: !!draft.visibleOnly, disabled: !draft.enabled, onChange: e => patch({ visibleOnly: e.target.checked }) }),
            h("span", null, "仅当前可见会话生成（省 token）")
          ),
          h("p", { style: S.hint }, draft.visibleOnly
            ? "开：只给界面上正在看的那个对话刷新碎碎念；后台还在跑的对话暂停调用模型（上下文照常记录，不丢消息），切回来时立刻补一批。窗口最小化、页面隐藏或停在设置页时也会暂停。"
            : "关：所有正在干活的对话各自生成（旧行为），后台看不见的对话也会持续消耗 token。")
        ),
        h("div", { style: S.row },
          h("label", { style: S.checkLabel },
            h("input", { type: "checkbox", checked: !!draft.gradient, onChange: e => patch({ gradient: e.target.checked }) }),
            h("span", null, "碎碎念文字用炫彩渐变")
          ),
          h("p", { style: S.hint }, "开：文字套上一层会缓缓流动的彩虹渐变色，配色随界面深浅色自动切换；关：沿用宿主原生的深潜蓝。")
        ),
        h("div", { style: S.row },
          h("label", { style: S.label }, h("span", null, "渐变流动速度"), h("span", { style: S.value }, "每圈 " + (Number(draft.gradientSpeed) || 4) + " 秒")),
          h("input", { type: "range", min: 1, max: 15, step: 1, disabled: !draft.gradient, value: Math.min(15, Math.max(1, Number(draft.gradientSpeed) || 4)), onChange: e => patch({ gradientSpeed: Number(e.target.value) }), style: S.range }),
          h("p", { style: S.hint }, draft.gradient ? "数字越小颜色流得越快，默认 4 秒一圈。" : "先勾选上面的炫彩渐变才会生效。")
        ),
        h("div", { style: S.row },
          h("label", { style: S.label }, h("span", null, "文字大小"), h("span", { style: S.value }, draft.fontSize > 0 ? draft.fontSize + " px" : "跟随正文")),
          h("label", { style: S.checkLabel },
            h("input", { type: "checkbox", checked: !draft.fontSize, onChange: e => patch({ fontSize: e.target.checked ? 0 : 14 }) }),
            h("span", null, "跟随正文文字大小（默认）")
          ),
          h("input", { type: "range", min: 10, max: 24, step: 1, disabled: !draft.fontSize, value: draft.fontSize > 0 ? draft.fontSize : 14, onChange: e => patch({ fontSize: Number(e.target.value) }), style: S.range }),
          h("p", { style: S.hint }, draft.fontSize > 0 ? "手动指定状态栏文字大小，范围 10–24 px。" : "和其他正文文字一样大（跟随 DSH 正文文字大小设置，通常 14 px）；想单独调大或调小，取消勾选后拖动滑块。")
        ),
        h("div", { style: S.row },
          h("label", { style: S.label }, h("span", null, "生成频率"), h("span", { style: S.value }, "每 " + seconds + " 秒")),
          h("input", { type: "range", min: 3, max: 300, step: 1, value: Math.min(300, Math.max(3, seconds)), onChange: e => patch({ intervalMs: Number(e.target.value) * 1000 }), style: S.range }),
          h("p", { style: S.hint }, draft.visibleOnly ? "当前可见的对话每隔这么久换一批新的碎碎念；切回后台对话时不等这个间隔，立刻生成。" : "每个正在干活的对话各自计时，每隔这么久换一批新的碎碎念。")
        ),
        h("div", { style: S.row },
          h("label", { style: S.label }, h("span", null, "每次生成条数"), h("span", { style: S.value }, draft.batchSize + " 条")),
          h("input", { type: "range", min: 2, max: 12, step: 1, value: draft.batchSize, onChange: e => patch({ batchSize: Number(e.target.value) }), style: S.range }),
          h("p", { style: S.hint }, "每批生成的短句数量，状态栏会在这批里轮换。")
        ),
        h("div", { style: S.row },
          h("label", { style: S.label }, h("span", null, "风格")),
          h("select", { value: draft.style, onChange: e => patch({ style: e.target.value }), style: S.select },
            ...styles.map(s => h("option", { key: s.id, value: s.id }, s.label))
          ),
          h("p", { style: S.hint }, currentStyle.desc || "")
        ),
        h("div", { style: S.row },
          h("label", { style: S.label }, h("span", null, "项目相关占比"), h("span", { style: S.value }, draft.projectRatio + "% 贴项目 / " + (100 - draft.projectRatio) + "% 崩出来")),
          h("input", { type: "range", min: 0, max: 100, step: 5, value: draft.projectRatio, onChange: e => patch({ projectRatio: Number(e.target.value) }), style: S.range }),
          h("p", { style: S.hint }, "100% = 全部贴着当前任务写；0% = 全部天马行空「崩出来」（像原插件那些奇奇怪怪的短句）；默认 50% 一半一半。")
        ),
        draft.style === "custom" ? h("div", { style: S.row },
          h("label", { style: S.label }, h("span", null, "自定义风格描述")),
          h("textarea", { rows: 3, maxLength: 600, value: draft.stylePrompt || "", placeholder: "比如：像相声演员一样边干活边抖包袱，偶尔用文言文…", onChange: e => patch({ stylePrompt: e.target.value }), style: S.textarea }),
          h("p", { style: S.hint }, "只在风格选「自定义」时生效，描述你想要的语气、口吻或梗。")
        ) : null,
        h("div", { style: S.row },
          h("label", { style: S.label }, h("span", null, "模型")),
          h("select", { value: modelValue, onChange: e => pickModel(e.target.value), style: S.select },
            h("option", { key: "auxiliary", value: "auxiliary" }, "跟随辅助模型配置" + (auxTarget ? "（" + auxTarget.provider + " / " + auxTarget.model + "）" : "")),
            ...models.map(m => h("option", { key: m.provider + "|" + m.model, value: m.provider + "|" + m.model }, (m.providerName || m.provider) + " · " + (m.label || m.model)))
          ),
          h("p", { style: S.hint }, "碎碎念调用哪个模型；只影响这个插件，不影响主对话。列表来自 DSH 当前已注册的 provider 与模型。")
        ),
        h("div", { style: S.row },
          h("label", { style: S.label }, h("span", null, "推理强度")),
          h("select", { value: effortValue, onChange: e => patch({ reasoningEffort: e.target.value }), style: S.select },
            h("option", { key: "auto", value: "" }, "自动（跟随模型最低档）"),
            ...efforts.map(e => h("option", { key: e.id, value: e.id }, effortLabel(e))),
            effortKnown ? null : h("option", { key: "current", value: effortValue }, effortValue + "（当前值）")
          ),
          h("p", { style: S.hint }, "越高的强度越慢、思考 token 越多；选「关闭推理（off）」就是不思考。" + (efforts.length === 0 && target ? " 当前模型没有可用的强度列表，可点「重新读取」刷新。" : "") + " 改完保存，下一次生成立即生效。" + (last && last.route ? " 最近实际使用：" + last.route + " · " + (last.effort || "-") : ""))
        ),
        h("div", { style: S.btns },
          h("button", { type: "button", style: S.primary, disabled: busy || !dirty, onClick: () => void save() }, busy ? "保存中…" : "保存并立即生效"),
          h("button", { type: "button", style: S.btn, disabled: busy, onClick: () => { setSaved(false); setError(""); void load(); } }, "重新读取"),
          saved ? h("span", { style: S.ok }, "已保存 ✓") : null,
          error ? h("span", { style: S.error }, "保存失败：" + error) : null
        )
      );
    }

    // ══ 输入框小鱼开关：共享状态 + 图标按钮 ══
    const toggleStore = { enabled: true, listeners: new Set() };
    function setToggleEnabled(value) {
      const next = !!value;
      if (toggleStore.enabled === next) return;
      toggleStore.enabled = next;
      for (const fn of toggleStore.listeners) {
        try { fn(next) } catch { /* ignore */ }
      }
    }
    function subscribeToggle(fn) {
      toggleStore.listeners.add(fn);
      return () => { toggleStore.listeners.delete(fn); };
    }

    const chipStyle = (on) => ({
      display: "inline-flex",
      alignItems: "center",
      justifyContent: "center",
      width: "26px",
      height: "26px",
      padding: 0,
      borderRadius: "6px",
      border: "none",
      background: "transparent",
      color: on ? "#3b82f6" : "var(--dsw-alias-label-secondary, #888)",
      opacity: on ? 1 : 0.6,
      cursor: "pointer",
      transition: "opacity .15s, color .15s",
    });
    const CHIP_CSS = ".dsh-fm-toggle:hover:not(:disabled){background:var(--dsw-alias-bg-layer-2, rgba(128,128,128,.14)) !important;opacity:1 !important;}";

    /** 17px 鲸鱼尾巴图标：开启时蓝色渐变实心，关闭时灰色 + 一条斜杠。 */
    function WhaleGlyph(props) {
      const off = !!(props && props.off);
      const gradId = "dsh-fm-whale-grad";
      const d = "M8 8.4C7.6 5.4 5.4 2.8 3 2.2 1.4 1.8 0.4 3.4 1 5.2 1.8 7.6 4 9.4 6.6 10.2 6.6 11.6 6.8 13 7.2 14.2 7.5 15.2 8.5 15.2 8.8 14.2 9.2 13 9.4 11.6 9.4 10.2 12 9.4 14.2 7.6 15 5.2 15.6 3.4 14.6 1.8 13 2.2 10.6 2.8 8.4 5.4 8 8.4Z";
      return h("svg", {
        width: 17, height: 17, viewBox: "0 0 16 16", fill: "none",
        "aria-hidden": true, style: { display: "block" },
      },
        off ? null : h("defs", null,
          h("linearGradient", { id: gradId, x1: "0", y1: "0", x2: "0", y2: "1" },
            h("stop", { offset: "0%", stopColor: "#60a5fa" }),
            h("stop", { offset: "100%", stopColor: "#2563eb" })
          )
        ),
        h("path", { d, fill: off ? "currentColor" : ("url(#" + gradId + ")") }),
        off ? null : h("ellipse", { cx: "3.6", cy: "4.6", rx: "1.1", ry: "0.8", fill: "#fff", opacity: "0.45", transform: "rotate(-35 3.6 4.6)" }),
        off ? h("path", { d: "M2.6 13.6L13.4 2.4", stroke: "currentColor", strokeWidth: 1.4, strokeLinecap: "round" }) : null
      );
    }

    function FishChip() {
      const [on, setOn] = react.useState(toggleStore.enabled);
      const [busy, setBusy] = react.useState(false);
      react.useEffect(() => subscribeToggle(setOn), []);
      const toggle = () => {
        if (busy) return;
        const next = !on;
        setBusy(true);
        setToggleEnabled(next);
        fetch(SETTINGS_URL, {
          method: "PUT",
          credentials: "same-origin",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ enabled: next }),
        })
          .then(async (response) => {
            const json = await response.json().catch(() => null);
            if (!response.ok || !json || !json.ok) throw new Error((json && json.error) || ("HTTP " + response.status));
            const actual = !!(json.config && json.config.enabled);
            setToggleEnabled(actual);
            report("chip-toggle", { on: actual ? "1" : "0" });
          })
          .catch((error) => {
            setToggleEnabled(!next);
            report("chip-toggle-err", { msg: String(error && error.message ? error.message : error).slice(0, 100) });
          })
          .finally(() => setBusy(false));
      };
      const title = on
        ? "大肥鱼碎碎念：开（点击关闭，状态栏换回 DSH 原生文案）"
        : "大肥鱼碎碎念：关（点击开启，状态栏换成大肥鱼的碎碎念）";
      return h("button", {
        type: "button",
        className: "dsh-fm-toggle",
        title,
        "aria-label": title,
        "aria-pressed": on ? "true" : "false",
        "data-fish-murmur-toggle": on ? "on" : "off",
        disabled: busy,
        onClick: toggle,
        style: chipStyle(on),
      }, h(WhaleGlyph, { off: !on }));
    }

    // ══ 状态栏接管：宿主运行行 [data-chat-running] 里显示本会话的碎碎念 ══
    const ROW_CLASS = "dsh-fm-row";
    const TEXT_CLASS = "dsh-fm-text";
    const RAINBOW_CLASS = "dsh-fm-rainbow";
    const RUNNING_ROW_SELECTOR = "[data-chat-running]";
    const RUNNING_TEXT_SELECTOR = '[class*="runningText"]';
    const RUNNING_CONTENT_SELECTOR = '[class*="runningContent"]';
    const ROTATOR_LINE_SELECTOR = "[data-dsh-status-rotator-line]";
    const PHRASE_ROTATE_MS = 7000;
    const TAKEOVER_TICK_MS = 500;
    /** 默认配色取自 dsh-status-rotator（MIT, © 2026 01Virex）的默认渐变，按深浅主题各一套 */
    const GRADIENT_NIGHT = ["#ff5f6d", "#ffc371", "#ffdd55", "#7dff7d", "#5fd4ff", "#a78bfa", "#ff8adb"];
    const GRADIENT_DAY = ["#d92b4b", "#c2410c", "#a16207", "#15803d", "#0e7490", "#6d28d9", "#be185d"];

    function isDarkTheme() {
      try { return !!(document.body && document.body.hasAttribute("data-ds-dark-theme")); } catch { return false; }
    }

    /** 纯 CSS 渐变文字：linear-gradient + background-clip:text + 背景位移动画（一圈无缝循环） */
    function gradientCss(colors, speed) {
      const dur = Math.max(1, Number(speed) || 4);
      const gradient = "linear-gradient(90deg, " + colors.join(", ") + ", " + colors[0] + ")";
      const sel = "." + TEXT_CLASS + "." + RAINBOW_CLASS;
      return sel + "{" +
        "background-image:" + gradient + ";" +
        "background-size:200% 100%;background-repeat:repeat-x;" +
        "-webkit-background-clip:text;background-clip:text;" +
        "color:transparent;-webkit-text-fill-color:transparent;" +
        "animation:dsh-fm-flow " + dur + "s linear infinite;" +
        "}" +
        "@keyframes dsh-fm-flow{to{background-position:200% 0;}}" +
        "@media (prefers-reduced-motion: reduce){" + sel + "{animation:none;}}";
    }

    function apply(ctx) {
      let disposed = false;
      let timer = null;
      let cache = new Map();
      let activeIds = new Set();
      let fetching = false;
      let failures = 0;
      let enabled = true;
      let appearance = { gradient: true, gradientSpeed: 4, fontSize: 0 };
      let settingsDisposer = null;
      let chipDisposer = null;
      let baseStyleEl = null;
      let gradientStyleEl = null;
      let chipStyleEl = null;
      let observer = null;
      /** 已接管的宿主运行行 → { textEl, sid, sig, index, rotatedAt } */
      const rows = new Map();
      let lastReported = "";
      /** 这个窗口的随机标识：宿主按窗口分别记可见性，多窗口各看各的会话互不覆盖 */
      const clientId = (typeof crypto !== "undefined" && crypto && typeof crypto.randomUUID === "function")
        ? crypto.randomUUID().slice(0, 18)
        : "c" + Math.random().toString(36).slice(2, 12);
      /** 最近一次报给宿主的可见会话（null = 还没报过；"" = 明确报了没人在看） */
      let presenceKey = null;

      const linesFor = (id) => {
        if (!id) return [];
        const entry = cache.get(id);
        if (!entry || !Array.isArray(entry.phrases)) return [];
        return entry.phrases.filter(item => typeof item === "string" && item.trim().length > 0);
      };

      /** 该会话此刻该显示哪些句子：有碎碎念用碎碎念；还在等第一批就用占位句；不是活跃会话则返回空（不接管） */
      const displayLines = (sid) => {
        if (!sid) return [];
        const lines = linesFor(sid);
        if (lines.length > 0) return lines;
        return activeIds.has(sid) ? [PENDING_LINE] : [];
      };

      const reportState = () => {
        const first = rows.values().next();
        const tag = (enabled ? "on" : "off") + "|" + rows.size + "|" + (appearance.gradient ? "g" + appearance.gradientSpeed : "plain") + "|" + (first.done ? "" : first.value.sid);
        if (tag === lastReported) return;
        lastReported = tag;
        report("status-row", { state: tag.slice(0, 120) });
      };

      const releaseRow = (row) => {
        const state = rows.get(row);
        if (state) {
          rows.delete(row);
          try { if (state.textEl && state.textEl.parentNode) state.textEl.parentNode.removeChild(state.textEl) } catch { /* ignore */ }
        }
        try { row.classList.remove(ROW_CLASS) } catch { /* ignore */ }
      };

      const releaseAll = () => {
        for (const row of Array.from(rows.keys())) releaseRow(row);
      };

      const adoptRow = (row) => {
        if (!enabled) { releaseRow(row); return; }
        const sid = currentSessionId();
        const lines = displayLines(sid);
        if (!sid || lines.length === 0) { releaseRow(row); return; }
        let state = rows.get(row);
        if (state && (!state.textEl || !state.textEl.isConnected)) {
          // 宿主重建了 runningContent，把我们的节点一起拆了：换一个新节点，轮换进度保留在 state 里
          const replacement = document.createElement("span");
          replacement.className = TEXT_CLASS;
          replacement.setAttribute("data-fish-murmur-text", "");
          state.textEl = replacement;
        }
        const content = row.querySelector(RUNNING_CONTENT_SELECTOR) || row;
        if (!state) {
          const textEl = document.createElement("span");
          textEl.className = TEXT_CLASS;
          textEl.setAttribute("data-fish-murmur-text", "");
          content.appendChild(textEl);
          state = { textEl, sid, sig: "", index: 0, rotatedAt: 0 };
          rows.set(row, state);
        } else if (state.textEl.parentNode !== content) {
          try { content.appendChild(state.textEl) } catch { /* ignore */ }
        }
        const sig = sid + "|" + lines.join("\n");
        if (state.sig !== sig) {
          state.sig = sig;
          state.index = 0;
          state.rotatedAt = Date.now();
        }
        state.sid = sid;
        const text = lines[state.index % lines.length];
        if (state.textEl.textContent !== text) state.textEl.textContent = text;
        try {
          row.classList.add(ROW_CLASS);
          state.textEl.classList.toggle(RAINBOW_CLASS, !!appearance.gradient);
          if (appearance.fontSize > 0) state.textEl.style.fontSize = appearance.fontSize + "px";
          else state.textEl.style.removeProperty("font-size");
        } catch { /* ignore */ }
      };

      /** 核对所有宿主运行行：该接管的接管、该放手的放手、被宿主挪走的节点重新挂上 */
      const reconcile = () => {
        if (disposed) return;
        try {
          if (!enabled) { releaseAll(); reportState(); return; }
          const seen = new Set();
          for (const row of Array.from(document.querySelectorAll(RUNNING_ROW_SELECTOR))) {
            if (row.hasAttribute("data-holding")) continue;
            seen.add(row);
            try { adoptRow(row) } catch { /* 单个行出错不影响其他行 */ }
          }
          for (const row of Array.from(rows.keys())) {
            if (!seen.has(row) || !row.isConnected) releaseRow(row);
          }
          reportState();
          pushPresence();
        } catch { /* ignore */ }
      };

      /** 每拍推进一次轮换：同一批里每 PHRASE_ROTATE_MS 换下一句；新一批到达时 adoptRow 已把下标归零 */
      const rotate = () => {
        const now = Date.now();
        for (const state of rows.values()) {
          try {
            const lines = displayLines(state.sid);
            if (lines.length <= 1 || !state.textEl || !state.textEl.isConnected) continue;
            if (now - state.rotatedAt < PHRASE_ROTATE_MS) continue;
            state.index = (state.index + 1) % lines.length;
            state.rotatedAt = now;
            state.textEl.textContent = lines[state.index];
          } catch { /* ignore */ }
        }
      };

      const applyAppearance = () => {
        try {
          if (gradientStyleEl) gradientStyleEl.textContent = gradientCss(isDarkTheme() ? GRADIENT_NIGHT : GRADIENT_DAY, appearance.gradientSpeed);
        } catch { /* ignore */ }
        for (const state of rows.values()) {
          try {
            state.textEl.classList.toggle(RAINBOW_CLASS, !!appearance.gradient);
            if (appearance.fontSize > 0) state.textEl.style.fontSize = appearance.fontSize + "px";
            else state.textEl.style.removeProperty("font-size");
          } catch { /* ignore */ }
        }
        reportState();
      };

      const presenceUrlFor = (sid) =>
        ENDPOINT + "?cid=" + encodeURIComponent(clientId) + "&sid=" + encodeURIComponent(sid) + "&vis=" + (sid ? "1" : "0");

      /** 每次轮询都顺带报一次心跳；返回的地址已带上当前可见会话 */
      const presenceUrl = () => {
        const sid = visibleSessionId();
        presenceKey = sid;
        return presenceUrlFor(sid);
      };

      /** 切换会话或页面可见性变化时立刻补报一次，不等下一个轮询周期 */
      const pushPresence = () => {
        if (disposed) return;
        const sid = visibleSessionId();
        if (sid === presenceKey) return;
        presenceKey = sid;
        fetch(presenceUrlFor(sid), { cache: "no-store", credentials: "same-origin" }).catch(() => {
          if (presenceKey === sid) presenceKey = null;
        });
      };

      const poll = async () => {
        if (disposed || fetching) return;
        fetching = true;
        try {
          const response = await fetch(presenceUrl(), { cache: "no-store", credentials: "same-origin" });
          if (response.ok) {
            const data = await response.json();
            if (data && data.ok && data.sessions && typeof data.sessions === "object") {
              if (data.config) {
                if (typeof data.config.enabled === "boolean") {
                  enabled = data.config.enabled;
                  setToggleEnabled(enabled);
                }
                const speed = Number(data.config.gradientSpeed);
                const size = Number(data.config.fontSize);
                const nextAppearance = {
                  gradient: typeof data.config.gradient === "boolean" ? data.config.gradient : appearance.gradient,
                  gradientSpeed: Number.isFinite(speed) ? Math.min(15, Math.max(1, Math.round(speed))) : appearance.gradientSpeed,
                  fontSize: Number.isFinite(size) ? (size <= 0 ? 0 : Math.min(24, Math.max(10, Math.round(size)))) : appearance.fontSize,
                };
                if (nextAppearance.gradient !== appearance.gradient || nextAppearance.gradientSpeed !== appearance.gradientSpeed || nextAppearance.fontSize !== appearance.fontSize) {
                  appearance = nextAppearance;
                  applyAppearance();
                }
              }
              const next = new Map();
              for (const [id, entry] of Object.entries(data.sessions)) {
                if (entry && Array.isArray(entry.phrases)) next.set(id, entry);
              }
              cache = next;
              activeIds = new Set(Array.isArray(data.active) ? data.active.filter(item => typeof item === "string") : []);
              reconcile();
              if (failures > 0) log(`recovered after ${failures} failure(s)`);
              failures = 0;
              return;
            }
          }
          failures++;
          if (failures <= 3) log(`poll HTTP ${response.status}`);
        } catch (error) {
          failures++;
          if (failures <= 3) log("poll failed:", error && error.message ? error.message : error);
        } finally {
          fetching = false;
        }
      };

      const loop = () => {
        if (disposed) return;
        void poll();
        timer = setTimeout(loop, POLL_MS);
        if (timer && typeof timer.unref === "function") timer.unref();
      };

      const startTakeover = () => {
        try {
          if (document.head) {
            baseStyleEl = document.createElement("style");
            baseStyleEl.setAttribute("data-fish-murmur", "status-row-style");
            baseStyleEl.textContent = [
              // 接管期间藏掉宿主自己的 shimmer 文案（保留原生鲸尾与读屏公告）
              "." + ROW_CLASS + " > " + RUNNING_CONTENT_SELECTOR + " > " + RUNNING_TEXT_SELECTOR + "{display:none !important;}",
              // 与 dsh-status-rotator 共存时，别让它自己的那条线挤进同一行
              "." + ROW_CLASS + " " + ROTATOR_LINE_SELECTOR + "{display:none !important;}",
              "." + TEXT_CLASS + "{display:inline-block;min-width:0;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:inherit;font-family:inherit;font-weight:inherit;font-style:inherit;font-size:var(--dsh-content-font-size,14px);line-height:1.2;letter-spacing:inherit;}",
            ].join("\n");
            document.head.appendChild(baseStyleEl);
            gradientStyleEl = document.createElement("style");
            gradientStyleEl.setAttribute("data-fish-murmur", "gradient-style");
            document.head.appendChild(gradientStyleEl);
          }
          applyAppearance();
        } catch { /* ignore */ }
        try {
          if (typeof MutationObserver === "function" && document.body) {
            observer = new MutationObserver((records) => {
              if (disposed) return;
              let themeChanged = false;
              let relevant = false;
              for (const record of records) {
                if (record.type === "attributes" && record.attributeName === "data-ds-dark-theme") themeChanged = true;
                else relevant = true;
              }
              if (themeChanged) applyAppearance();
              if (relevant) reconcile();
            });
            observer.observe(document.body, {
              childList: true,
              subtree: true,
              attributes: true,
              attributeFilter: ["data-ds-dark-theme", "data-conversation-session", "data-holding"],
            });
          }
        } catch { /* ignore */ }
        // 兜底拍：防宿主重建节点 / 漏事件；顺手推进句子轮换
        const ticker = setInterval(() => {
          if (disposed) return;
          try { reconcile() } catch { /* ignore */ }
          try { rotate() } catch { /* ignore */ }
        }, TAKEOVER_TICK_MS);
        if (ticker && typeof ticker.unref === "function") ticker.unref();
        return ticker;
      };

      let ticker = null;
      const onVisibilityChange = () => { try { pushPresence() } catch { /* ignore */ } };
      try { document.addEventListener("visibilitychange", onVisibilityChange); } catch { /* ignore */ }

      const cleanup = () => {
        disposed = true;
        report("cleanup", { sid: currentSessionId() || "" });
        try { document.removeEventListener("visibilitychange", onVisibilityChange); } catch { /* ignore */ }
        if (timer) { clearTimeout(timer); timer = null }
        if (ticker) { clearInterval(ticker); ticker = null }
        if (observer) { try { observer.disconnect() } catch { /* ignore */ } observer = null }
        releaseAll();
        if (typeof settingsDisposer === "function") {
          try { settingsDisposer() } catch { /* ignore */ }
          settingsDisposer = null;
        }
        if (typeof chipDisposer === "function") {
          try { chipDisposer() } catch { /* ignore */ }
          chipDisposer = null;
        }
        for (const el of [baseStyleEl, gradientStyleEl, chipStyleEl]) {
          if (el && el.parentNode) { try { el.parentNode.removeChild(el) } catch { /* ignore */ } }
        }
        baseStyleEl = null;
        gradientStyleEl = null;
        chipStyleEl = null;
        cache.clear();
        activeIds.clear();
      };

      // 注册「大肥鱼碎碎念」设置页到 DSH 设置面板
      try {
        const slots = ctx.slots || (typeof ctx.get === "function" ? ctx.get("slots") : null);
        if (slots && typeof slots.inject === "function" && typeof slots.register === "function") {
          settingsDisposer = slots.inject("settings.section", () => slots.register({
            name: "settings.section",
            id: "fish-murmur",
            order: 60,
            label: () => "大肥鱼碎碎念",
          }, FishMurmurSettingsPanel));
          report("settings-registered");
        } else {
          report("no-slots");
        }
      } catch (error) {
        report("settings-err", { msg: String(error && error.message ? error.message : error).slice(0, 120) });
      }

      // 对话输入框工具栏（左侧，记忆开关旁边）的小鱼图标：一点切换碎碎念开/关
      try {
        const slots = ctx.slots || (typeof ctx.get === "function" ? ctx.get("slots") : null);
        if (slots && typeof slots.inject === "function" && typeof slots.register === "function") {
          if (typeof document !== "undefined" && document.head) {
            chipStyleEl = document.createElement("style");
            chipStyleEl.setAttribute("data-fish-murmur", "toggle-style");
            chipStyleEl.textContent = CHIP_CSS;
            document.head.appendChild(chipStyleEl);
          }
          chipDisposer = slots.inject("conversation.input.left", () => slots.register({
            name: "conversation.input.left",
            id: "fish-murmur-toggle",
            order: 110,
          }, FishChip));
          report("chip-registered");
        }
      } catch (error) {
        report("chip-err", { msg: String(error && error.message ? error.message : error).slice(0, 120) });
      }

      ticker = startTakeover();
      if (typeof ctx.effect === "function") ctx.effect(() => cleanup, "fish-murmur: poll + status-row takeover");
      report("apply", { sid: currentSessionId() || "", ver: "0.5.5" });
      loop();
      log("client loaded v0.5.5; standalone status-row takeover, visible-session heartbeat, polling", ENDPOINT);
    }

    exports.name = name;
    exports.inject = inject;
    exports.apply = apply;
    return module.exports;
  }
});
