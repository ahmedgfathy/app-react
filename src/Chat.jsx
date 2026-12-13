import { useCallback, useEffect, useMemo, useRef, useState } from "react";

const PER_PAGE = 20;

const ICON = {
  copy: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <rect x="9" y="9" width="12" height="12" rx="2" />
      <path d="M5 15V5a2 2 0 0 1 2-2h10" />
    </svg>
  ),
  chevron: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="m6 9 6 6 6-6" />
    </svg>
  ),
  search: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="11" cy="11" r="7" />
      <path d="m20 20-3.5-3.5" />
    </svg>
  ),
  close: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
      <path d="M18 6 6 18M6 6l12 12" />
    </svg>
  ),
  prev: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="m9 18 6-6-6-6" />
    </svg>
  ),
  next: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="m15 18-6-6 6-6" />
    </svg>
  ),
  inbox: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
      <path d="M22 12h-6l-2 3h-4l-2-3H2" />
      <path d="M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z" />
    </svg>
  ),
  alert: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="12" cy="12" r="9" />
      <path d="M12 8v4M12 16h.01" />
    </svg>
  ),
  messages: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M21 15a2 2 0 0 1-2 2H8l-4 4V5a2 2 0 0 1 2-2h13a2 2 0 0 1 2 2z" />
    </svg>
  ),
  chats: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" />
      <circle cx="9" cy="7" r="4" />
      <path d="M23 21v-2a4 4 0 0 0-3-3.87" />
      <path d="M16 3.13a4 4 0 0 1 0 7.75" />
    </svg>
  ),
  phone: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M22 16.92v3a2 2 0 0 1-2.18 2 19.79 19.79 0 0 1-8.63-3.07 19.5 19.5 0 0 1-6-6A19.79 19.79 0 0 1 2.12 4.18 2 2 0 0 1 4.11 2h3a2 2 0 0 1 2 1.72c.13.96.36 1.9.7 2.81a2 2 0 0 1-.45 2.11L8.09 9.91a16 16 0 0 0 6 6l1.27-1.27a2 2 0 0 1 2.11-.45c.9.34 1.85.57 2.81.7A2 2 0 0 1 22 16.92z" />
    </svg>
  ),
  calendar: (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <rect x="3" y="4" width="18" height="18" rx="2" />
      <path d="M16 2v4M8 2v4M3 10h18" />
    </svg>
  ),
};

const num = (value) => Number(value || 0).toLocaleString("en-US");

function when(value) {
  if (!value) return { date: "", time: "" };
  const iso = value.replace("T", " ");
  return { date: iso.slice(0, 10), time: iso.slice(11, 16) };
}

const WA_INTRO = "السلام عليكم كنت بسال عن الوحدة";

// Make an international number for wa.me from a local or +20 number.
function waNumber(phone) {
  let digits = String(phone || "").replace(/[^\d]/g, "");
  if (digits.startsWith("00")) digits = digits.slice(2);
  if (digits.startsWith("20") && digits.length === 12) return digits;
  if (digits.startsWith("0") && digits.length === 11) return `20${digits.slice(1)}`;
  return digits;
}

function waLink(phone, body) {
  const text = body && body.trim() ? `${WA_INTRO} ${body.trim()}` : WA_INTRO;
  return `https://wa.me/${waNumber(phone)}?text=${encodeURIComponent(text)}`;
}

// Copy without waiting, so the browser keeps the click permission.
function copyNow(value) {
  try {
    const area = document.createElement("textarea");
    area.value = value;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.top = "-1000px";
    document.body.append(area);
    area.select();
    area.setSelectionRange(0, value.length);
    const ok = document.execCommand("copy");
    area.remove();
    return ok;
  } catch {
    return false;
  }
}

function Phone({ phone }) {
  if (!phone) return <span className="muted">—</span>;
  return (
    <span className="phone-chip">
      <a className="phone-text" href={`tel:${phone}`} dir="ltr">{phone}</a>
    </span>
  );
}

function CopyButton({ value, onCopy, label }) {
  return (
    <button type="button" className="copy" title="نسخ الرقم" aria-label={label} onClick={() => onCopy(value)}>
      {ICON.copy}
    </button>
  );
}

function pageList(current, total) {
  const set = new Set([1, total]);
  for (let p = current - 2; p <= current + 2; p++) if (p >= 1 && p <= total) set.add(p);
  const sorted = [...set].sort((a, b) => a - b);
  const out = [];
  let prev = 0;
  for (const p of sorted) {
    if (prev && p - prev > 1) out.push(null);
    out.push(p);
    prev = p;
  }
  return out;
}

export default function Chat({ user, onLogout }) {
  const [query, setQuery] = useState("");
  const [applied, setApplied] = useState("");
  const [page, setPage] = useState(1);
  const [data, setData] = useState({ items: [], total: 0, pages: 1, page: 1, perPage: PER_PAGE });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [openId, setOpenId] = useState(null);
  const [toast, setToast] = useState("");
  const [stats, setStats] = useState(null);
  const timer = useRef(null);
  const toastTimer = useRef(null);
  const latestMessageId = useRef(null);

  const load = useCallback(async (q, p, signal, quiet = false, fresh = false) => {
    if (!quiet) {
      setLoading(true);
      setError("");
    }
    try {
      const params = new URLSearchParams({ page: String(p), perPage: String(PER_PAGE), order: "desc" });
      if (q) params.set("q", q);
      if (fresh) params.set("fresh", "1");
      const res = await fetch(`/api/messages?${params}`, { signal, cache: "no-store" });
      if (res.status === 401) {
        onLogout?.();
        return false;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = await res.json();
      setData(json);
      const newestId = json.items.reduce((max, message) => Math.max(max, message.id), 0);
      latestMessageId.current = Math.max(latestMessageId.current || 0, newestId);
      return true;
    } catch (err) {
      if (err.name !== "AbortError") {
        if (quiet) console.error("Live message refresh failed:", err);
        else setError(err.message);
      }
      return false;
    } finally {
      if (!quiet && !signal?.aborted) setLoading(false);
    }
  }, [onLogout]);

  useEffect(() => {
    const ctrl = new AbortController();
    load(applied, page, ctrl.signal);
    return () => ctrl.abort();
  }, [applied, page, load]);

  useEffect(() => {
    setOpenId(null);
  }, [applied, page]);

  useEffect(() => {
    const ctrl = new AbortController();
    fetch("/api/stats", { signal: ctrl.signal })
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error(`HTTP ${res.status}`))))
      .then(setStats)
      .catch((err) => { if (err.name !== "AbortError") setStats(null); });
    return () => ctrl.abort();
  }, []);

  useEffect(() => {
    const ctrl = new AbortController();
    let checking = false;

    async function checkForNewMessages() {
      if (checking || document.visibilityState !== "visible") return;
      checking = true;
      try {
        const res = await fetch("/api/messages/latest", { signal: ctrl.signal, cache: "no-store" });
        if (res.status === 401) {
          onLogout?.();
          return;
        }
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const { id } = await res.json();
        if (latestMessageId.current === null) {
          latestMessageId.current = id;
          return;
        }
        if (id > latestMessageId.current) {
          if (!await load(applied, page, ctrl.signal, true, true)) return;
          latestMessageId.current = id;
          const statsRes = await fetch("/api/stats?fresh=1", { signal: ctrl.signal, cache: "no-store" });
          if (statsRes.status === 401) {
            onLogout?.();
            return;
          }
          if (!statsRes.ok) throw new Error(`HTTP ${statsRes.status}`);
          setStats(await statsRes.json());
        }
      } catch (err) {
        if (err.name !== "AbortError") console.error("Live message check failed:", err);
      } finally {
        checking = false;
      }
    }

    const interval = setInterval(checkForNewMessages, 10000);
    document.addEventListener("visibilitychange", checkForNewMessages);
    checkForNewMessages();
    return () => {
      ctrl.abort();
      clearInterval(interval);
      document.removeEventListener("visibilitychange", checkForNewMessages);
    };
  }, [applied, page, load, onLogout]);

  useEffect(() => {
    function onKey(e) {
      if (e.key === "Escape" && document.activeElement?.id === "q") {
        setQuery("");
      }
    }
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  function onQueryChange(value) {
    setQuery(value);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      setApplied(value.trim());
      setPage(1);
    }, 280);
  }

  function clearSearch() {
    clearTimeout(timer.current);
    setQuery("");
    setApplied("");
    setPage(1);
  }

  function showToast(message) {
    setToast(message);
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(""), 2000);
  }

  async function copy(value, label = "تم نسخ الرقم") {
    let ok = copyNow(value);
    if (!ok) {
      try {
        await navigator.clipboard.writeText(value);
        ok = true;
      } catch {
        ok = false;
      }
    }
    showToast(ok ? label : "لم يتم النسخ");
    return ok;
  }

  // Copy the message text, then open WhatsApp with the greeting and the text.
  function sendWhatsApp(phone, body) {
    const text = body && body.trim() ? body.trim() : "";
    const copied = copyNow(text || phone);
    if (!copied) {
      navigator.clipboard?.writeText(text || phone).catch(() => {});
    }
    showToast(copied ? (text ? "تم نسخ الرسالة وفتح واتساب" : "تم فتح واتساب") : "تم فتح واتساب");
    window.open(waLink(phone, text), "_blank", "noopener");
  }

  const from = data.total === 0 ? 0 : (data.page - 1) * data.perPage + 1;
  const to = Math.min(data.total, data.page * data.perPage);
  const pages = useMemo(() => pageList(data.page, data.pages), [data.page, data.pages]);

  return (
    <div className="app">
      <header className="topbar">
        <div className="user-bar">
          <span className="user-name">{user?.name}</span>
          {user?.role === "user" && user.daysLeft != null && (
            <span className={`sub-chip${user.daysLeft <= 0 ? " is-expired" : ""}`}>
              {user.daysLeft <= 0 ? "انتهى الاشتراك" : `متبقي ${num(user.daysLeft)} يوم`}
            </span>
          )}
          <button type="button" className="btn btn-ghost btn-sm" onClick={onLogout}>خروج</button>
        </div>
        <div className="search-field">
          <span className="search-icon">{ICON.search}</span>
          <input
            id="q"
            type="search"
            autoComplete="off"
            placeholder="ابحث بالاسم أو رقم الموبايل أو نص الرسالة…"
            aria-label="بحث في الرسائل"
            value={query}
            onChange={(e) => onQueryChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                clearTimeout(timer.current);
                setApplied(query.trim());
                setPage(1);
              }
            }}
          />
          {query && (
            <button type="button" className="search-clear" aria-label="مسح البحث" onClick={clearSearch}>
              {ICON.close}
            </button>
          )}
        </div>

        <section className="stats" aria-label="إحصاءات عامة">
          <article className="stat">
            <span className="stat-icon" aria-hidden="true">{ICON.messages}</span>
            <div className="stat-body">
              <span className="stat-label">إجمالي الرسائل</span>
              <strong className="stat-value">{stats ? num(stats.messages) : "—"}</strong>
            </div>
          </article>
          <article className="stat">
            <span className="stat-icon" aria-hidden="true">{ICON.chats}</span>
            <div className="stat-body">
              <span className="stat-label">الجروبات</span>
              <strong className="stat-value">{stats ? num(stats.chats) : "—"}</strong>
            </div>
          </article>
          <article className="stat">
            <span className="stat-icon" aria-hidden="true">{ICON.phone}</span>
            <div className="stat-body">
              <span className="stat-label">أرقام الموبايل</span>
              <strong className="stat-value">{stats ? num(stats.phones) : "—"}</strong>
            </div>
          </article>
          <article className="stat">
            <span className="stat-icon" aria-hidden="true">{ICON.calendar}</span>
            <div className="stat-body">
              <span className="stat-label">الفترة الزمنية</span>
              <strong className="stat-value stat-range" dir="ltr">
                {stats ? `${stats.first_date || "—"} — ${stats.last_date || "—"}` : "—"}
              </strong>
            </div>
          </article>
        </section>
      </header>

      <section className="table-card" aria-label="قائمة الرسائل">
        <div className="table-scroll">
          {loading && (
            <div className="skeleton" aria-hidden="true">
              {Array.from({ length: 9 }, (_, i) => (
                <div className="skeleton-row" key={i}>
                  {Array.from({ length: 6 }, (_, j) => <span key={j} />)}
                </div>
              ))}
            </div>
          )}

          {!loading && error && (
            <div className="state">
              {ICON.alert}
              <h2>تعذر تحميل البيانات</h2>
              <p>{error}</p>
              <button type="button" className="btn btn-primary" onClick={() => load(applied, page)}>إعادة المحاولة</button>
            </div>
          )}

          {!loading && !error && data.items.length === 0 && (
            <div className="state">
              {ICON.inbox}
              <h2>لا توجد رسائل مطابقة</h2>
              {applied && <p>جرّب كلمة بحث أخرى.</p>}
              {applied && <button type="button" className="btn" onClick={clearSearch}>مسح البحث</button>}
            </div>
          )}

          {!loading && !error && data.items.length > 0 && (
            <table className="msg-table">
              <colgroup>
                <col className="col-date" /><col className="col-sender" /><col className="col-phone" />
                <col className="col-chat" /><col className="col-message" /><col className="col-actions" />
              </colgroup>
              <thead>
                <tr>
                  <th scope="col">التاريخ</th>
                  <th scope="col">المرسل</th>
                  <th scope="col">الموبايل</th>
                  <th scope="col">الجروب</th>
                  <th scope="col">الرسالة</th>
                  <th scope="col"><span className="sr-only">الإجراءات</span></th>
                </tr>
              </thead>
              <tbody>
                {data.items.map((m) => {
                  const t = when(m.sent_at);
                  const open = openId === m.id;
                  return [
                    <tr
                      key={m.id}
                      className={`row${open ? " is-open" : ""}`}
                      tabIndex={0}
                      aria-expanded={open}
                      onClick={() => setOpenId(open ? null : m.id)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          setOpenId(open ? null : m.id);
                        }
                      }}
                    >
                      <td className="cell-date"><span className="d">{t.date}</span><span className="t">{t.time}</span></td>
                      <td className="cell-sender">
                        {m.sender ? <div className="truncate" title={m.sender}>{m.sender}</div> : <span className="muted">رسالة نظام</span>}
                      </td>
                      <td className="cell-phone">
                        {m.sender_phone ? (
                          <span className="phone-chip">
                            <button
                              type="button"
                              className="phone-text phone-link"
                              dir="ltr"
                              data-wa={waLink(m.sender_phone, m.body)}
                              title="نسخ الرسالة وفتح واتساب"
                              aria-label={`${m.sender_phone} نسخ الرسالة وفتح واتساب`}
                              onClick={(e) => { e.stopPropagation(); sendWhatsApp(m.sender_phone, m.body); }}
                            >
                              {m.sender_phone}
                            </button>
                            <CopyButton value={m.sender_phone} onCopy={copy} label={`نسخ رقم ${m.sender_phone}`} />
                          </span>
                        ) : <span className="muted">—</span>}
                      </td>
                      <td className="cell-chat"><span className="chat-badge" title={m.chat_name}>{m.chat_name}</span></td>
                      <td className="cell-message">
                        {m.is_deleted
                          ? <span className="msg-preview is-deleted">تم حذف هذه الرسالة</span>
                          : m.body && m.body.trim()
                            ? <span className="msg-preview" title={m.body.trim().slice(0, 300)}>{m.body.trim().replace(/\s+/g, " ")}</span>
                            : <span className="muted">—</span>}
                      </td>
                      <td className="cell-actions"><span className="row-toggle" aria-hidden="true">{ICON.chevron}</span></td>
                    </tr>,
                    <tr className="detail" key={`${m.id}-detail`} hidden={!open}>
                      <td colSpan={6}>
                        <div className="detail-panel">
                          <div className="detail-meta">
                            <div className="item"><span className="k">المرسل</span><span className="v">{m.sender || "رسالة نظام"}</span></div>
                            <div className="item">
                              <span className="k">الموبايل</span>
                              <span className="v">
                                {m.sender_phone ? (
                                  <span className="phone-chip">
                                    <button
                                      type="button"
                                      className="phone-text phone-link"
                                      dir="ltr"
                                      data-wa={waLink(m.sender_phone, m.body)}
                                      title="نسخ الرسالة وفتح واتساب"
                                      onClick={() => sendWhatsApp(m.sender_phone, m.body)}
                                    >
                                      {m.sender_phone}
                                    </button>
                                    <CopyButton value={m.sender_phone} onCopy={copy} label={`نسخ رقم ${m.sender_phone}`} />
                                  </span>
                                ) : <span className="muted">غير متوفر</span>}
                              </span>
                            </div>
                            <div className="item"><span className="k">الجروب</span><span className="v">{m.chat_name}</span></div>
                            <div className="item">
                              <span className="k">التاريخ والوقت</span>
                              <span className="v" dir="ltr">{m.sent_at ? m.sent_at.replace("T", " ").slice(0, 16) : ""}</span>
                            </div>
                          </div>
                          <div className="detail-message">
                            <span className="k">الرسالة كاملة</span>
                            <div className="v">
                              {m.is_deleted
                                ? <span className="muted">تم حذف هذه الرسالة</span>
                                : m.body && m.body.trim()
                                  ? m.body.trim()
                                  : <span className="muted">لا يوجد نص في هذه الرسالة.</span>}
                            </div>
                          </div>
                        </div>
                      </td>
                    </tr>,
                  ];
                })}
              </tbody>
            </table>
          )}
        </div>
      </section>

      {!loading && !error && (
        <nav className="pagination" aria-label="ترقيم الصفحات">
          <div className="summary">
            عرض <strong>{num(from)}–{num(to)}</strong> من <strong>{num(data.total)}</strong> رسالة
          </div>
          <div className="pages">
            <button type="button" data-page="first" aria-label="الصفحة الأولى" disabled={data.page === 1} onClick={() => setPage(1)}>
              {ICON.prev}{ICON.prev}
            </button>
            <button type="button" aria-label="الصفحة السابقة" disabled={data.page === 1} onClick={() => setPage(data.page - 1)}>
              {ICON.prev}
            </button>
            {pages.map((p, i) =>
              p === null ? (
                <span className="dots" key={`d${i}`}>…</span>
              ) : (
                <button
                  key={p}
                  type="button"
                  className={p === data.page ? "is-active" : ""}
                  aria-current={p === data.page ? "page" : undefined}
                  onClick={() => setPage(p)}
                >
                  {p}
                </button>
              )
            )}
            <button type="button" aria-label="الصفحة التالية" disabled={data.page === data.pages} onClick={() => setPage(data.page + 1)}>
              {ICON.next}
            </button>
            <button type="button" data-page="last" aria-label="الصفحة الأخيرة" disabled={data.page === data.pages} onClick={() => setPage(data.pages)}>
              {ICON.next}{ICON.next}
            </button>
          </div>
        </nav>
      )}

      <div className="toast" role="status" aria-live="polite" hidden={!toast}>{toast}</div>
    </div>
  );
}
