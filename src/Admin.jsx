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
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [busyId, setBusyId] = useState(null);
  const [notice, setNotice] = useState(null);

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

  useEffect(() => { load(); }, [load]);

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

      {data && (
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
