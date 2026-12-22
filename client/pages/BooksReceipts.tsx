import { ChangeEvent, useCallback, useEffect, useState } from "react";
import { supabase } from "../lib/supabase";
import { uploadToB2 } from "../lib/b2Upload";
import { downloadBooksDocument } from "../lib/attachmentDownload";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "../components/ui/card";
import { Input } from "../components/ui/input";
import { useToast } from "../hooks/use-toast";
import { RefreshCw } from "lucide-react";
import { BOOKS_SUPPORTED_CURRENCIES } from "../lib/booksCurrency";

const RECEIPT_FOLDER = "books/receipts";
const MAX_FILE_BYTES = 5 * 1024 * 1024;
const POLL_INTERVAL_MS = 5000;
const ALLOWED_EXTENSIONS = ["jpg", "jpeg", "png", "webp", "pdf"];

type Receipt = {
  id: string;
  file_name: string;
  receipt_url: string;
  status: "pending" | "processing" | "ready" | "failed" | "approved";
  error_message: string | null;
  vendor: string | null;
  receipt_date: string | null;
  currency_code: string | null;
  subtotal_amount: number | null;
  tax_amount: number | null;
  total_amount: number | null;
  validation_notes: string | null;
  created_at: string;
};

type ReviewDraft = { description: string; expenseDate: string; currency: string; amount: string; tax: string };

const sha256Hex = async (file: File) => {
  const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
};

const formatAmount = (value: number) => value.toLocaleString(undefined, { maximumFractionDigits: 2 });

const defaultDraft = (receipt: Receipt, baseCurrency: string): ReviewDraft => {
  const tax = receipt.tax_amount ?? 0;
  const net = receipt.subtotal_amount ?? (receipt.total_amount != null ? receipt.total_amount - tax : null);
  return {
    description: receipt.vendor ?? receipt.file_name,
    expenseDate: receipt.receipt_date ?? new Date().toISOString().slice(0, 10),
    currency: receipt.currency_code ?? baseCurrency,
    amount: net != null ? String(net) : "",
    tax: String(tax),
  };
};

const BooksReceipts = ({ organizationId, baseCurrency }: { organizationId: string; baseCurrency: string }) => {
  const { toast } = useToast();
  const [receipts, setReceipts] = useState<Receipt[]>([]);
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [approvingId, setApprovingId] = useState<string | null>(null);
  const [edits, setEdits] = useState<Record<string, Partial<ReviewDraft>>>({});

  const loadReceipts = useCallback(async () => {
    const { data, error } = await supabase
      .from("books_receipts")
      .select("id,file_name,receipt_url,status,error_message,vendor,receipt_date,currency_code,subtotal_amount,tax_amount,total_amount,validation_notes,created_at")
      .eq("organization_id", organizationId)
      .order("created_at", { ascending: false })
      .limit(100);
    if (error) {
      toast({ title: "Receipts could not load", description: error.message, variant: "destructive" });
    } else {
      setReceipts((data ?? []) as Receipt[]);
    }
    setLoading(false);
  }, [organizationId, toast]);

  useEffect(() => {
    void loadReceipts();
  }, [loadReceipts]);

  const hasActiveReceipt = receipts.some((item) => item.status === "pending" || item.status === "processing");
  useEffect(() => {
    if (!hasActiveReceipt) return;
    const timer = window.setInterval(() => void loadReceipts(), POLL_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [hasActiveReceipt, loadReceipts]);

  const uploadReceipt = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    const extension = file.name.split(".").pop()?.toLowerCase() ?? "";
    if (!ALLOWED_EXTENSIONS.includes(extension)) {
      toast({ title: "Choose a receipt image or PDF", description: "Upload a JPG, PNG, WEBP, or PDF file.", variant: "destructive" });
      return;
    }
    if (file.size > MAX_FILE_BYTES) {
      toast({ title: "File is too large", description: "Receipts must be 5 MB or smaller.", variant: "destructive" });
      return;
    }

    setUploading(true);
    try {
      const { data: userData, error: authError } = await supabase.auth.getUser();
      if (authError || !userData.user) throw new Error("Your session could not be verified. Sign in again and retry.");

      const fileHash = await sha256Hex(file);
      const { data: duplicate, error: duplicateError } = await supabase
        .from("books_receipts")
        .select("file_name,status")
        .eq("organization_id", organizationId)
        .eq("file_sha256", fileHash)
        .neq("status", "failed")
        .limit(1)
        .maybeSingle();
      if (duplicateError) throw duplicateError;
      if (duplicate) {
        toast({ title: "Receipt already uploaded", description: `${duplicate.file_name} is already in your receipts.`, variant: "destructive" });
        return;
      }

      const uploaded = await uploadToB2(file, RECEIPT_FOLDER);
      if (uploaded.error) throw new Error(uploaded.error);

      const { error } = await supabase.from("books_receipts").insert({
        organization_id: organizationId,
        file_name: file.name,
        storage_key: uploaded.filename,
        receipt_url: uploaded.publicUrl,
        file_sha256: fileHash,
        uploaded_by: userData.user.id,
        status: "pending",
      });
      if (error) {
        if (error.code === "23505") throw new Error("This receipt was just uploaded. Refresh the list to see it.");
        throw error;
      }

      toast({ title: "Receipt uploaded", description: "It will appear for review once it has been read." });
      await loadReceipts();
    } catch (error) {
      toast({ title: "Receipt upload failed", description: error instanceof Error ? error.message : "Please try again.", variant: "destructive" });
    } finally {
      setUploading(false);
    }
  };

  const draftFor = (receipt: Receipt): ReviewDraft => ({ ...defaultDraft(receipt, baseCurrency), ...edits[receipt.id] });

  const updateDraft = (receipt: Receipt, patch: Partial<ReviewDraft>) => {
    setEdits((current) => ({ ...current, [receipt.id]: { ...current[receipt.id], ...patch } }));
  };

  const approve = async (receipt: Receipt) => {
    const draft = draftFor(receipt);
    const amount = Number(draft.amount);
    const tax = Number(draft.tax || 0);
    if (!draft.description.trim() || !draft.expenseDate || !(amount > 0) || !(tax >= 0)) {
      toast({ title: "Check the receipt details", description: "Enter a description, a date, an amount above zero, and a tax amount of zero or more.", variant: "destructive" });
      return;
    }

    setApprovingId(receipt.id);
    const { error } = await supabase.rpc("approve_books_receipt", {
      p_receipt_id: receipt.id,
      p_description: draft.description.trim(),
      p_expense_date: draft.expenseDate,
      p_currency_code: draft.currency,
      p_amount: amount,
      p_tax_amount: tax,
    });
    setApprovingId(null);
    if (error) {
      toast({ title: "Receipt could not be approved", description: error.message, variant: "destructive" });
      return;
    }
    toast({ title: "Expense created", description: "The receipt is now a Books expense and has been posted to the ledger." });
    setEdits((current) => {
      const next = { ...current };
      delete next[receipt.id];
      return next;
    });
    await loadReceipts();
  };

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle>Upload receipt</CardTitle>
          <p className="text-sm text-muted-foreground">Upload a receipt photo or PDF. It is read automatically; you review and approve it before it becomes an expense.</p>
        </CardHeader>
        <CardContent className="space-y-3">
          <Input type="file" accept=".jpg,.jpeg,.png,.webp,.pdf,image/jpeg,image/png,image/webp,application/pdf" disabled={uploading} onChange={(event) => void uploadReceipt(event)} aria-label="Receipt file" />
          {uploading && <p className="text-sm text-muted-foreground">Uploading receipt…</p>}
        </CardContent>
      </Card>

      <Card className="overflow-hidden">
        <CardHeader className="flex flex-row items-center justify-between space-y-0 border-b bg-muted/20">
          <CardTitle>Receipts</CardTitle>
          <Button type="button" variant="outline" size="sm" onClick={() => void loadReceipts()} disabled={loading}>
            <RefreshCw className="mr-2 h-4 w-4" />Refresh
          </Button>
        </CardHeader>
        <CardContent className="space-y-4 p-4">
          {receipts.length === 0 && <p className="text-sm text-muted-foreground">{loading ? "Loading receipts…" : "No receipts uploaded yet."}</p>}
          {receipts.map((receipt) => {
            const draft = draftFor(receipt);
            const isReady = receipt.status === "ready";
            return (
              <div key={receipt.id} className="space-y-3 rounded-md border p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="font-medium">{receipt.file_name}</p>
                    <p className="text-xs text-muted-foreground">{new Date(receipt.created_at).toLocaleString("en-GB")}</p>
                  </div>
                  <div className="flex items-center gap-2">
                    <Badge variant={receipt.status === "failed" ? "destructive" : receipt.status === "ready" || receipt.status === "approved" ? "default" : "outline"}>{receipt.status}</Badge>
                    <Button type="button" variant="ghost" size="sm" onClick={() => void downloadBooksDocument(receipt.receipt_url)}>View file</Button>
                  </div>
                </div>

                {receipt.status === "failed" && receipt.error_message && <p className="text-sm text-destructive">{receipt.error_message}</p>}
                {receipt.status === "approved" && <p className="text-sm text-muted-foreground">Approved and recorded as an expense.</p>}
                {receipt.validation_notes && isReady && <p className="text-sm text-amber-700">{receipt.validation_notes}</p>}

                {isReady && (
                  <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
                    <div className="space-y-1 lg:col-span-2">
                      <label className="text-xs font-medium" htmlFor={`receipt-description-${receipt.id}`}>Vendor / description</label>
                      <Input id={`receipt-description-${receipt.id}`} value={draft.description} onChange={(event) => updateDraft(receipt, { description: event.target.value })} />
                    </div>
                    <div className="space-y-1">
                      <label className="text-xs font-medium" htmlFor={`receipt-date-${receipt.id}`}>Date</label>
                      <Input id={`receipt-date-${receipt.id}`} type="date" value={draft.expenseDate} onChange={(event) => updateDraft(receipt, { expenseDate: event.target.value })} />
                    </div>
                    <div className="space-y-1">
                      <label className="text-xs font-medium" htmlFor={`receipt-currency-${receipt.id}`}>Currency</label>
                      <select id={`receipt-currency-${receipt.id}`} className="flex h-10 w-full rounded-md border border-input bg-background px-3 text-sm" value={draft.currency} onChange={(event) => updateDraft(receipt, { currency: event.target.value })}>
                        {BOOKS_SUPPORTED_CURRENCIES.map((code) => <option key={code} value={code}>{code}</option>)}
                      </select>
                    </div>
                    <div className="space-y-1">
                      <label className="text-xs font-medium" htmlFor={`receipt-amount-${receipt.id}`}>Amount before tax</label>
                      <Input id={`receipt-amount-${receipt.id}`} type="number" min="0" step="0.01" value={draft.amount} onChange={(event) => updateDraft(receipt, { amount: event.target.value })} />
                    </div>
                    <div className="space-y-1">
                      <label className="text-xs font-medium" htmlFor={`receipt-tax-${receipt.id}`}>Tax</label>
                      <Input id={`receipt-tax-${receipt.id}`} type="number" min="0" step="0.01" value={draft.tax} onChange={(event) => updateDraft(receipt, { tax: event.target.value })} />
                    </div>
                    <div className="flex flex-wrap items-end justify-between gap-3 lg:col-span-5">
                      <p className="text-sm text-muted-foreground">
                        Total {formatAmount(Number(draft.amount || 0) + Number(draft.tax || 0))} {draft.currency}
                        {receipt.total_amount != null && <> · read as {formatAmount(receipt.total_amount)} {receipt.currency_code}</>}
                      </p>
                      <Button type="button" onClick={() => void approve(receipt)} disabled={approvingId === receipt.id}>
                        {approvingId === receipt.id ? "Approving…" : "Approve as expense"}
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </CardContent>
      </Card>
    </div>
  );
};

export default BooksReceipts;
