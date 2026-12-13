import { useState } from "react";

const PAYMENT_METHODS = [
  { id: "instapay", name: "InstaPay", number: "01104807751" },
  { id: "vodafone-cash", name: "Vodafone Cash", number: "01002778090" },
];

function PaymentMethods({ instapay, vodafoneCash, copied, onCopy }) {
  const methods = [
    { ...PAYMENT_METHODS[0], number: instapay || PAYMENT_METHODS[0].number },
    { ...PAYMENT_METHODS[1], number: vodafoneCash || PAYMENT_METHODS[1].number },
  ];

  return (
    <div className="payment-methods">
      {methods.map((method) => (
        <div className="payment-method" key={method.id}>
          <div className="payment-method-info">
            <span className="payment-name">{method.name}</span>
            <code className="payment-number" dir="ltr">{method.number}</code>
          </div>
          <button
            type="button"
            className="btn payment-copy"
            onClick={() => onCopy(method.number)}
            aria-label={`نسخ رقم ${method.name}`}
          >
            {copied === method.number ? "تم النسخ" : "نسخ الرقم"}
          </button>
        </div>
      ))}
    </div>
  );
}

export default function Auth({ onLogin }) {
  const [mode, setMode] = useState("login");
  const [name, setName] = useState("");
  const [mobile, setMobile] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState(null);
  const [copied, setCopied] = useState("");
  const [copyError, setCopyError] = useState("");

  function switchMode(next) {
    setMode(next);
    setError("");
    setCopyError("");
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

  async function copyPayment(value) {
    setCopyError("");
    try {
      await navigator.clipboard.writeText(value);
      setCopied(value);
      window.setTimeout(() => {
        setCopied((current) => current === value ? "" : current);
      }, 1800);
    } catch {
      setCopyError("تعذر نسخ الرقم تلقائيًا. يمكنك تحديده ونسخه يدويًا.");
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
            <p>ادفع عبر InstaPay أو Vodafone Cash على أحد الرقمين:</p>
            <PaymentMethods
              instapay={done.instapay}
              vodafoneCash={done.vodafoneCash}
              copied={copied}
              onCopy={copyPayment}
            />
            {copyError && <p className="payment-error" role="alert">{copyError}</p>}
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
            <div className="register-payment">
              <p>الاشتراك {done?.price || 100} جنيه شهريًا. يمكنك الدفع عبر:</p>
              <PaymentMethods copied={copied} onCopy={copyPayment} />
              {copyError && <p className="payment-error" role="alert">{copyError}</p>}
              <p className="auth-note">بعد التسجيل انتظر تفعيل الإدارة.</p>
            </div>
          )}
        </form>
      </div>
    </div>
  );
}
