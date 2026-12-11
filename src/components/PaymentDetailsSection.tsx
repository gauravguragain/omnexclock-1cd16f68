import { useEffect, useState } from "react";
import { portalPayment, isValidPortalPin, PORTAL_PIN_LENGTH } from "@/lib/portalPin";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { CreditCard, Save, Shield, Pencil, Lock, X, KeyRound } from "lucide-react";
import { useToast } from "@/hooks/use-toast";

interface Props {
  employeeCode: string | null;
  businessCode: string | null;
}

const digitsOnly = (v: string) => v.replace(/\D/g, "");
const fmtABN = (abn: string) => {
  const d = digitsOnly(abn);
  if (d.length !== 11) return d;
  return `${d.slice(0, 2)} ${d.slice(2, 5)} ${d.slice(5, 8)} ${d.slice(8, 11)}`;
};

interface SavedDetails {
  abn: string;
  account_name: string;
  bsb: string;
  account_number: string;
}

export default function PaymentDetailsSection({ employeeCode, businessCode }: Props) {
  const { toast } = useToast();
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [editing, setEditing] = useState(false);
  const [saved, setSaved] = useState<SavedDetails>({ abn: "", account_name: "", bsb: "", account_number: "" });
  const [abn, setAbn] = useState("");
  const [accountName, setAccountName] = useState("");
  const [bsb, setBsb] = useState("");
  const [accountNumber, setAccountNumber] = useState("");

  // Bank details stay locked until the staff member's PIN is accepted; the session
  // token lives only in this screen's memory and lasts 15 minutes.
  const [token, setToken] = useState<string | null>(null);
  const [mode, setMode] = useState<"pin" | "setup">("pin");
  const [pin, setPin] = useState("");
  const [setupCode, setSetupCode] = useState("");
  const [newPin, setNewPin] = useState("");
  const [codeSent, setCodeSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [gateError, setGateError] = useState("");
  const codes = { business_code: businessCode, employee_code: employeeCode };

  const lock = (message = "") => {
    setToken(null); setPin(""); setMode("pin"); setGateError(message);
    setSaved({ abn: "", account_name: "", bsb: "", account_number: "" });
    setAbn(""); setAccountName(""); setBsb(""); setAccountNumber("");
  };

  const load = async (t: string) => {
    setLoading(true);
    const res = await portalPayment<{ details: SavedDetails }>({ action: "get", token: t });
    if (res.ok === false) { setLoading(false); lock(res.error); return; }
    const next = res.details;
    setSaved(next);
    setAbn(next.abn ? fmtABN(next.abn) : "");
    setAccountName(next.account_name);
    setBsb(next.bsb);
    setAccountNumber(next.account_number);
    // Start locked when any details already exist; auto-open when nothing saved
    const hasAny = !!(next.abn || next.account_name || next.bsb || next.account_number);
    setEditing(!hasAny);
    setLoading(false);
  };

  useEffect(() => {
    lock();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [employeeCode, businessCode]);

  const unlock = async (t: string) => { setToken(t); setGateError(""); setPin(""); setSetupCode(""); setNewPin(""); setCodeSent(false); await load(t); };

  const submitPin = async () => {
    if (!employeeCode || !businessCode) return;
    setBusy(true); setGateError("");
    const res = await portalPayment<{ token: string }>({ action: "login", ...codes, pin });
    setBusy(false);
    if (res.ok === false) {
      if (res.reason === "no_pin") { setMode("setup"); setGateError("You have not set a PIN yet. Request a setup code to create one."); }
      else setGateError(res.error);
      setPin("");
      return;
    }
    await unlock(res.token);
  };

  const requestCode = async () => {
    if (!employeeCode || !businessCode) return;
    setBusy(true); setGateError("");
    const res = await portalPayment({ action: "request_code", ...codes });
    setBusy(false);
    if (res.ok === false) { setGateError(res.error); return; }
    setCodeSent(true);
    toast({ title: "Code sent", description: "Check the email address your manager has on file for you." });
  };

  const submitNewPin = async () => {
    if (!employeeCode || !isValidPortalPin(newPin, employeeCode)) {
      setGateError("Choose a 6-digit PIN that is different from your staff code.");
      return;
    }
    setBusy(true); setGateError("");
    const res = await portalPayment<{ token: string }>({ action: "set_pin", ...codes, code: setupCode, new_pin: newPin });
    setBusy(false);
    if (res.ok === false) { setGateError(res.error); return; }
    toast({ title: "PIN saved", description: "Use this PIN whenever you open your payment details." });
    await unlock(res.token);
  };

  const cancelEdit = () => {
    setAbn(saved.abn ? fmtABN(saved.abn) : "");
    setAccountName(saved.account_name);
    setBsb(saved.bsb);
    setAccountNumber(saved.account_number);
    setEditing(false);
  };

  const save = async () => {
    const abnDigits = digitsOnly(abn);
    if (abnDigits && abnDigits.length !== 11) {
      toast({ title: "Invalid ABN", description: "ABN must be exactly 11 digits.", variant: "destructive" });
      return;
    }
    setSaving(true);
    const res = await portalPayment({
      action: "update", token,
      abn: abnDigits || null,
      account_name: accountName || null,
      bsb: bsb || null,
      account_number: accountNumber || null,
    });
    setSaving(false);
    if (res.ok === false) {
      if (res.reason === "expired") { lock(res.error); return; }
      toast({ title: "Save failed", description: res.error, variant: "destructive" });
      return;
    }
    toast({ title: "Payment details saved", description: "Your details are now locked. Tap Edit to change them." });
    setSaved({
      abn: abnDigits,
      account_name: accountName,
      bsb,
      account_number: accountNumber,
    });
    setEditing(false);
  };

  const hasAny = !!(saved.abn || saved.account_name || saved.bsb || saved.account_number);

  const Row = ({ label, value }: { label: string; value: string }) => (
    <div className="flex items-start justify-between gap-3 py-1.5 border-b border-border/40 last:border-0">
      <span className="text-xs text-muted-foreground">{label}</span>
      <span className="text-sm font-mono font-semibold text-foreground text-right break-all">{value || "—"}</span>
    </div>
  );

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="pb-3">
          <div className="flex items-center justify-between gap-2">
            <CardTitle className="text-base flex items-center gap-2">
              <CreditCard className="h-4 w-4 text-primary" /> Payment Details
              {!editing && hasAny && <Lock className="h-3.5 w-3.5 text-muted-foreground" />}
            </CardTitle>
            {token && !editing && hasAny && (
              <Button size="sm" variant="outline" onClick={() => setEditing(true)}>
                <Pencil className="mr-1.5 h-3.5 w-3.5" /> Edit
              </Button>
            )}
          </div>
          <p className="text-xs text-muted-foreground">
            Used to generate your weekly invoices. Protected by your personal PIN.
          </p>
        </CardHeader>
        <CardContent className="space-y-4">
          {!token ? (
            <div className="space-y-3">
              {mode === "pin" ? (
                <>
                  <div className="space-y-2">
                    <Label className="text-xs flex items-center gap-1.5"><KeyRound className="h-3.5 w-3.5" /> Enter your {PORTAL_PIN_LENGTH}-digit PIN</Label>
                    <Input type="password" inputMode="numeric" autoComplete="off" maxLength={PORTAL_PIN_LENGTH} value={pin}
                      onChange={(e) => setPin(digitsOnly(e.target.value))}
                      onKeyDown={(e) => { if (e.key === "Enter" && pin.length === PORTAL_PIN_LENGTH && !busy) submitPin(); }} />
                  </div>
                  <Button className="w-full" onClick={submitPin} disabled={busy || pin.length !== PORTAL_PIN_LENGTH}>
                    {busy ? "Checking..." : "Unlock payment details"}
                  </Button>
                  <Button variant="link" size="sm" className="w-full" onClick={() => { setMode("setup"); setGateError(""); }}>
                    First time here or forgot your PIN?
                  </Button>
                </>
              ) : (
                <>
                  <p className="text-xs text-muted-foreground">
                    We'll email a one-time code to the address your manager has on file. Enter it below and choose your PIN.
                  </p>
                  <Button variant="outline" className="w-full" onClick={requestCode} disabled={busy}>
                    {codeSent ? "Send a new code" : "Email me a setup code"}
                  </Button>
                  <div className="grid grid-cols-2 gap-3">
                    <div className="space-y-2">
                      <Label className="text-xs">Code from email</Label>
                      <Input inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={setupCode} onChange={(e) => setSetupCode(digitsOnly(e.target.value))} />
                    </div>
                    <div className="space-y-2">
                      <Label className="text-xs">New {PORTAL_PIN_LENGTH}-digit PIN</Label>
                      <Input type="password" inputMode="numeric" autoComplete="new-password" maxLength={PORTAL_PIN_LENGTH} value={newPin} onChange={(e) => setNewPin(digitsOnly(e.target.value))} />
                    </div>
                  </div>
                  <Button className="w-full" onClick={submitNewPin} disabled={busy || setupCode.length !== 6 || newPin.length !== PORTAL_PIN_LENGTH}>
                    {busy ? "Saving..." : "Save PIN and unlock"}
                  </Button>
                  <Button variant="link" size="sm" className="w-full" onClick={() => { setMode("pin"); setGateError(""); }}>
                    I already have a PIN
                  </Button>
                </>
              )}
              {gateError && <p className="text-xs text-destructive" role="alert">{gateError}</p>}
            </div>
          ) : loading ? (
            <p className="text-xs text-muted-foreground">Loading…</p>
          ) : !editing ? (
            <div className="rounded-lg bg-muted border border-border p-3">
              <Row label="ABN" value={saved.abn ? fmtABN(saved.abn) : ""} />
              <Row label="Account Name" value={saved.account_name} />
              <Row label="BSB" value={saved.bsb} />
              <Row label="Account Number" value={saved.account_number} />
            </div>
          ) : (
            <>
              <div className="space-y-2">
                <Label className="text-xs">ABN (11 digits)</Label>
                <Input
                  inputMode="numeric"
                  placeholder="e.g. 12 345 678 901"
                  value={abn}
                  onChange={(e) => setAbn(e.target.value)}
                  onBlur={() => setAbn(fmtABN(abn))}
                  maxLength={14}
                />
              </div>
              <div className="space-y-2">
                <Label className="text-xs">Account Name</Label>
                <Input value={accountName} onChange={(e) => setAccountName(e.target.value)} placeholder="Full name on your bank account" />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-2">
                  <Label className="text-xs">BSB</Label>
                  <Input inputMode="numeric" placeholder="e.g. 062-000" value={bsb} onChange={(e) => setBsb(e.target.value)} maxLength={10} />
                </div>
                <div className="space-y-2">
                  <Label className="text-xs">Account Number</Label>
                  <Input inputMode="numeric" value={accountNumber} onChange={(e) => setAccountNumber(e.target.value)} maxLength={20} />
                </div>
              </div>

              <div className="flex gap-2">
                <Button className="flex-1" onClick={save} disabled={saving}>
                  <Save className="mr-1.5 h-4 w-4" />
                  {saving ? "Saving..." : "Save & Lock"}
                </Button>
                {hasAny && (
                  <Button variant="outline" onClick={cancelEdit} disabled={saving}>
                    <X className="mr-1.5 h-4 w-4" /> Cancel
                  </Button>
                )}
              </div>
            </>
          )}

          <div className="rounded-lg bg-secondary/50 border border-border/60 p-3 flex gap-2">
            <Shield className="h-3.5 w-3.5 text-primary flex-shrink-0 mt-0.5" />
            <p className="text-[11px] text-muted-foreground leading-relaxed">
              These details are stored securely and only visible to you and your business's Super Admin. Contact your admin if you need help.
            </p>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}
