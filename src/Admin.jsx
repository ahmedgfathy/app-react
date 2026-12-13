import { useCallback, useEffect, useState } from "react";

const STATUS = {
  pending: { label: "بانتظار التفعيل", cls: "badge-pending" },
  active: { label: "مفعل", cls: "badge-active" },
  suspended: { label: "موقوف", cls: "badge-suspended" },
  deleted: { label: "محذوف", cls: "badge-deleted" },
};

function stamp(iso) {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function daysText(user) {
  if (user.status === "deleted") return "—";
  if (user.daysLeft == null) return "—";
  if (user.daysLeft <= 0) return "انتهى";
  return `${user.daysLeft} يوم`;
}

export default function Admin({ user, onLogout }) {
  const [tab, setTab] = useState("users");
  const [wa, setWa] = useState({ scanning: false, groups: [], selected: [] });
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [busyId, setBusyId] = useState(null);
  const [notice, setNotice] = useState(null);
  const [status, setStatus] = useState(null);
  const [statusError, setStatusError] = useState("");
  const [statusLoading, setStatusLoading] = useState(false);

  const load = useCallback(async () => {
    setError("");
    try {
      const res = await fetch("/api/admin/users");
      if (res.status === 401) return onLogout();
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "تعذر تحميل المستخدمين.");
      setData(json);
    } catch (err) {
      setError(err.message);
    }
  }, [onLogout]);

  const loadStatus = useCallback(async () => {
    setStatusError("");
    setStatusLoading(true);
    try {
      const res = await fetch("/api/admin/status");
      if (res.status === 401) return onLogout();
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "تعذر تحميل الحالة.");
      setStatus(json);
    } catch (err) {
      setStatusError(err.message);
    } finally {
      setStatusLoading(false);
    }
  }, [onLogout]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => {
    if (tab === "status") loadStatus();
  }, [tab, loadStatus]);
  useEffect(() => {
    if (tab !== "status") return;
    const id = setInterval(loadStatus, 30000);
    return () => clearInterval(id);
  }, [tab, loadStatus]);
  useEffect(() => {
    if (tab !== "whatsapp") return;
    const id = setInterval(() => {
      fetch("/api/admin/whatsapp/status")
        .then((r) => r.json())
        .then((j) => setWa(j))
        .catch(() => {});
    }, 30000);
    return () => clearInterval(id);
  }, [tab]);

  async function act(id, action) {
    if (action === "delete" && !window.confirm("حذف هذا المستخدم؟ لن يستطيع الدخول أو التسجيل بهذا الرقم مرة أخرى.")) return;
    if (action === "reset-period" && !window.confirm("تصفير فترة الاشتراك؟ سيعود الحساب إلى «بانتظار التفعيل».")) return;
    setBusyId(id);
    setError("");
    try {
      const res = await fetch(`/api/admin/users/${id}/${action}`, { method: action === "delete" ? "DELETE" : "POST" });
      if (res.status === 401) return onLogout();
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || "تعذر تنفيذ الأمر.");
      if (json.password) {
        setNotice({ title: "كلمة سر جديدة", mobile: json.mobile, password: json.password });
      }
      await load();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusyId(null);
    }
  }

  const items = data?.items || [];

  return (
    <div className="admin">
      <header className="admin-head">
        <div>
          <h1>لوحة الإدارة</h1>
          <p>إدارة الأعضاء والاشتراكات</p>
        </div>
        <div className="admin-who">
          <span>{user.name}</span>
          <button type="button" className="btn btn-ghost btn-sm" onClick={onLogout}>خروج</button>
        </div>
      </header>

      <div className="admin-tabs" role="tablist">
        <button type="button" className={tab === "users" ? "is-active" : ""} onClick={() => setTab("users")}>الأعضاء</button>
        <button type="button" className={tab === "whatsapp" ? "is-active" : ""} onClick={() => setTab("whatsapp")}>مسح المجموعات</button>
        <button type="button" className={tab === "status" ? "is-active" : ""} onClick={() => setTab("status")}>حالة النظام</button>
      </div>

      {tab === "users" && data && (
        <div className="admin-counts">
          <span className="chip">الكل <b>{data.counts.all}</b></span>
          <span className="chip chip-pending">بانتظار التفعيل <b>{data.counts.pending}</b></span>
          <span className="chip chip-active">مفعل <b>{data.counts.active}</b></span>
          <span className="chip chip-suspended">موقوف <b>{data.counts.suspended}</b></span>
          <span className="chip chip-deleted">محذوف <b>{data.counts.deleted}</b></span>
          <span className="chip chip-gold">الاشتراك {data.price} جنيه / {data.subDays} يوم</span>
        </div>
      )}

      {error && <div className="auth-error" role="alert">{error}</div>}

      {tab === "users" && (
      <div className="table-card admin-table-card">
        {!data && !error && <div className="state"><h2>جارٍ التحميل…</h2></div>}
        {data && items.length === 0 && <div className="state"><h2>لا يوجد مستخدمون بعد</h2></div>}
        {data && items.length > 0 && (
          <div className="table-scroll">
            <table className="admin-table">
              <thead>
                <tr>
                  <th>الاسم</th>
                  <th>الموبايل</th>
                  <th>تاريخ التسجيل</th>
                  <th>الحالة</th>
                  <th>بداية الاشتراك</th>
                  <th>نهاية الاشتراك</th>
                  <th>الأيام المتبقية</th>
                  <th>إجراءات</th>
                </tr>
              </thead>
              <tbody>
                {items.map((u) => {
                  const st = STATUS[u.status] || STATUS.pending;
                  const busy = busyId === u.id;
                  return (
                    <tr key={u.id} className={u.status === "deleted" ? "is-deleted" : ""}>
                      <td data-label="الاسم">{u.name}</td>
                      <td data-label="الموبايل"><span className="mono" dir="ltr">{u.mobile}</span></td>
                      <td data-label="تاريخ التسجيل"><span className="mono">{stamp(u.createdAt)}</span></td>
                      <td data-label="الحالة"><span className={`badge ${st.cls}`}>{st.label}</span></td>
                      <td data-label="بداية الاشتراك"><span className="mono">{stamp(u.subStart)}</span></td>
                      <td data-label="نهاية الاشتراك"><span className="mono">{stamp(u.subEnd)}</span></td>
                      <td data-label="الأيام المتبقية">
                        <span className={`days${u.daysLeft != null && u.daysLeft <= 3 && u.status === "active" ? " is-low" : ""}`}>
                          {daysText(u)}
                        </span>
                      </td>
                      <td data-label="إجراءات">
                        <div className="row-actions">
                          {u.status === "pending" && (
                            <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => act(u.id, "activate")}>تفعيل</button>
                          )}
                          {(u.status === "active" || u.status === "suspended") && (
                            <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => act(u.id, "renew")}>تجديد 30 يوم</button>
                          )}
                          {u.status === "active" && (
                            <button type="button" className="btn btn-sm" disabled={busy} onClick={() => act(u.id, "suspend")}>إيقاف</button>
                          )}
                          {u.status === "suspended" && (
                            <button type="button" className="btn btn-sm" disabled={busy} onClick={() => act(u.id, "activate")}>إعادة تفعيل</button>
                          )}
                          {u.status !== "deleted" && (
                            <>
                              <button type="button" className="btn btn-sm" disabled={busy} onClick={() => act(u.id, "reset-password")}>باسورد جديد</button>
                              <button type="button" className="btn btn-sm" disabled={busy} onClick={() => act(u.id, "reset-period")}>تصفير الفترة</button>
                              <button type="button" className="btn btn-sm btn-danger" disabled={busy} onClick={() => act(u.id, "delete")}>حذف</button>
                            </>
                          )}
                          {u.status === "deleted" && <span className="muted">محظور نهائيًا</span>}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
      )}

      {tab === "status" && (
        <div className="status-panel">
          {statusLoading && !status && <div className="state"><h2>جارٍ التحميل…</h2></div>}
          {statusError && <div className="auth-error" role="alert">{statusError}</div>}
          {status && (
            <div className="status-grid">
              <div className="status-card">
                <h3>قاعدة البيانات</h3>
                <ul>
                  <li><span>المضيف</span><b dir="ltr">{status.dbHost}</b></li>
                  <li><span>البيئة</span><b>{status.env}</b></li>
                  <li><span>رسائل</span><b>{status.db.messages?.toLocaleString?.("en-US") ?? status.db.messages}</b></li>
                  <li><span>محادثات</span><b>{status.db.chats}</b></li>
                  <li><span>مستخدمون</span><b>{status.db.users}</b></li>
                  <li><span>ملفات وسائط</span><b>{status.db.media}</b></li>
                  <li><span>جلسات</span><b>{status.db.sessions}</b></li>
                  <li><span>جلسات نشطة</span><b>{status.db.activeSessions}</b></li>
                  <li><span>بانتظار التفعيل</span><b>{status.db.pendingUsers}</b></li>
                  <li><span>محذوفون</span><b>{status.db.deletedUsers}</b></li>
                </ul>
              </div>
              <div className="status-card">
                <h3>الخادم</h3>
                <ul>
                  <li><span>Node</span><b>{status.server.node}</b></li>
                  <li><span>المنصة</span><b>{status.server.platform}</b></li>
                  <li><span>وقت التشغيل</span><b>{Math.floor(status.server.uptimeSeconds / 60)} min</b></li>
                  <li><span>الذاكرة (RSS)</span><b>{Math.round(status.server.memory.rss / 1024 / 1024)} MB</b></li>
                  <li><span>الذاكرة (Heap)</span><b>{Math.round(status.server.memory.heapUsed / 1024 / 1024)} / {Math.round(status.server.memory.heapTotal / 1024 / 1024)} MB</b></li>
                  <li><span>الوقت</span><b dir="ltr">{status.server.now}</b></li>
                </ul>
              </div>
            </div>
          )}
        </div>
      )}

      {tab === "whatsapp" && (
        <div className="status-panel">
          <h2>مسح المجموعات</h2>
          <p className="muted">يمكن للإدارة مسح المجموعات وربطها بالتطبيق. الرسائل من المجموعات المرتبطة ستظهر فوراً.</p>
          <div className="status-card" style="margin-bottom: 18px;">
            <h3>رمز الاستجابة السريعة (QR)</h3>
            <div id="wa-qr" style="width: 180px; height: 180px; margin: 0 auto; background: var(--ink-1); border: 1px solid var(--line-2); border-radius: 8; display: grid; place-items: center; color: var(--muted);">
              {wa.qr ? "QR جاهز" : "جارٍ التحميل..."}
            </div>
            <small className="muted" style="display: block; text-align: center; margin-top: 8px;">
              أنقر لتهيئة واتساب
            </small>
          </div>
          <div className="status-grid" style="gap: 24px; align-items: flex-start;">
            <div className="status-card" style="max-width: 500px;">
              <h3>المجموعات المكتشفة</h3>
              {wa.groups.length === 0 && <p className="muted">لا توجد مجموعات بعد. اضغط "تهيئة واتساب" أولاً.</p>}
              {wa.groups.length > 0 && (
                <ul>
                  {wa.groups.map((g) => (
                    <li key={g.id} style="display: flex; justify-content: space-between; align-items: center; padding: 6px 10px; border-bottom: 1px dashed var(--line); font-size: 13px;">
                      <span>{g.name}</span>
                      <label style="display: flex; align-items: center; gap: 6px; cursor: pointer;">
                        <input
                          type="checkbox"
                          checked={wa.selected.includes(g.id)}
                          onChange={(e) => {
                            const selected = e.target.checked
                              ? [...wa.selected, g.id]
                              : wa.selected.filter((id) => id !== g.id);
                            setWa({ ...wa, selected });
                          }}
                        />
                        اختيار
                      </label>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div className="status-card" style="max-width: 500px;">
              <h3>المجموعات المحددة</h3>
              {wa.selected.length === 0 && <p className="muted">لا توجد مجموعات محددة.</p>}
              {wa.selected.length > 0 && (
                <ul>
                  {wa.selected.map((id) => {
                    const g = wa.groups.find((x) => x.id === id);
                    return (
                      <li key={id} style="display: flex; justify-content: space-between; align-items: center; padding: 6px 10px; border-bottom: 1px dashed var(--line); font-size: 13px;">
                        <span>{g ? g.name : `مجموعة ${id}`}</span>
                        <button
                          type="button"
                          className="btn btn-sm btn-danger"
                          onClick={() => setWa({ ...wa, selected: wa.selected.filter((i) => i !== id) })}
                        >
                          إلغاء
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </div>
          <div className="status-card">
            <h3>الإجراءات</h3>
            <button
              type="button"
              className="btn btn-primary block"
              onClick={() => {
                fetch("/api/admin/whatsapp/qr")
                  .then((r) => r.json())
                  .then((j) => {
                    setWa({ ...wa, qr: j.qr, scanning: j.ok });
                  });
              }}
            >
              تهيئة واتساب
            </button>
            <p className="muted" style="margin-top: 8px;">
              يتم مسح الرمز بواسطة تطبيق واتساب بيزنس على الموبايل. بعد الاتصال سيتم اكتشاف المجموعات تلقائياً.
            </p>
          </div>
        </div>
      )}

      {notice && (
        <div className="modal-backdrop" role="dialog" aria-modal="true">
          <div className="modal">
            <h2>{notice.title}</h2>
            <p>أعطِ هذا الباسورد للمستخدم على رقم <span className="mono" dir="ltr">{notice.mobile}</span>.</p>
            <code className="new-pass" dir="ltr">{notice.password}</code>
            <div className="modal-actions">
              <button type="button" className="btn btn-primary" onClick={() => setNotice(null)}>تم</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
