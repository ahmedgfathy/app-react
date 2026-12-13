import { useState } from "react";

export default function Auth({ onLogin }) {
  const [mode, setMode] = useState("login");
  const [name, setName] = useState("");
  const [mobile, setMobile] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState(null);
  const [copied, setCopied] = useState(false);

  function switchMode(next) {
    setMode(next);
    setError("");
    setDone(null);
  }

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const path = mode === "login" ? "/api/auth/login" : "/api/auth/register";
      const body = mode === "login" ? { mobile, password } : { name, mobile, password };
      const res = await fetch(path, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || "حدث خطأ. حاول مرة أخرى.");
      if (mode === "login") {
        onLogin(json.user);
      } else {
        setDone(json);
        setMode("done");
      }
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function copyInstapay(value) {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  }

  if (mode === "done" && done) {
    return (
      <div className="auth-wrap">
        <div className="auth-card wide">
          <div className="auth-mark">✓</div>
          <h1 className="auth-title">تم تسجيلك بنجاح</h1>
          <p className="auth-text">انتظر تفعيل حسابك من الإدارة خلال ساعتين.</p>

          <div className="auth-summary">
            <div><span>الاسم</span><strong>{name}</strong></div>
            <div><span>الموبايل</span><strong dir="ltr">{mobile}</strong></div>
          </div>

          <div className="pay-box">
            <h2>اشتراك {done.price} جنيه شهريًا</h2>
            <p>حوّل المبلغ على إنستاباي إلى هذا العنوان:</p>
            <div className="pay-address">
              <code dir="ltr">{done.instapay}</code>
              <button type="button" className="btn btn-sm" onClick={() => copyInstapay(done.instapay)}>
                {copied ? "تم النسخ" : "نسخ"}
              </button>
            </div>
            <p className="auth-note">بعد الدفع تواصل مع الإدارة لتأكيد التفعيل. التفعيل يفتح الحساب 30 يومًا.</p>
          </div>

          <button type="button" className="btn btn-primary block" onClick={() => switchMode("login")}>
            العودة لتسجيل الدخول
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="auth-wrap">
      <div className="auth-card">
        <div className="auth-brand">
          <img className="auth-logo-img" src="/logo.jpg" alt="" aria-hidden="true" />
          <div>
            <h1>سجل محادثات الوسيط العقاري</h1>
            <p>دخول الأعضاء فقط</p>
          </div>
        </div>

        <div className="auth-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={mode === "login"}
            className={mode === "login" ? "is-active" : ""}
            onClick={() => switchMode("login")}
          >
            تسجيل الدخول
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === "register"}
            className={mode === "register" ? "is-active" : ""}
            onClick={() => switchMode("register")}
          >
            حساب جديد
          </button>
        </div>

        <form onSubmit={submit} className="auth-form">
          {mode === "register" && (
            <label className="field">
              <span>الاسم</span>
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                autoComplete="name"
                placeholder="اكتب اسمك"
                required
              />
            </label>
          )}

          <label className="field">
            <span>رقم الموبايل</span>
            <input
              value={mobile}
              onChange={(e) => setMobile(e.target.value)}
              inputMode="numeric"
              autoComplete="username"
              dir="ltr"
              placeholder="01xxxxxxxxx"
              required
            />
            <em>رقم الموبايل هو اسم المستخدم.</em>
          </label>

          <label className="field">
            <span>كلمة السر</span>
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete={mode === "login" ? "current-password" : "new-password"}
              placeholder="6 حروف أو أرقام على الأقل"
              minLength={6}
              required
            />
          </label>

          {error && <div className="auth-error" role="alert">{error}</div>}

          <button type="submit" className="btn btn-primary block" disabled={busy}>
            {busy ? "انتظر…" : mode === "login" ? "دخول" : "إنشاء الحساب"}
          </button>

          {mode === "register" && (
            <p className="auth-note">
              بعد التسجيل انتظر تفعيل الإدارة. الاشتراك {done?.price || 100} جنيه شهريًا على إنستاباي ahmedgfathy@instapay.
            </p>
          )}
        </form>
      </div>
    </div>
  );
}
