import { ChangeEvent, useCallback, useEffect, useState } from "react";
import { supabase } from "../lib/supabase";
import { uploadToB2 } from "../lib/b2Upload";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "../components/ui/card";
import { Input } from "../components/ui/input";
import { useToast } from "../hooks/use-toast";
import { RefreshCw } from "lucide-react";
import { BOOKS_SUPPORTED_CURRENCIES } from "../lib/booksCurrency";

const BANK_IMPORT_FOLDER = "books/bank-imports";
const MAX_FILE_BYTES = 5 * 1024 * 1024;
const ROW_LIMIT = 500;
const POLL_INTERVAL_MS = 5000;

type BankImport = {
  id: string;
  file_name: string;
  currency_code: string;
  status: "pending" | "processing" | "ready" | "failed" | "completed";
  error_message: string | null;
  duplicate_rows_skipped: number;
  created_at: string;
};

type BankImportRow = {
  id: string;
  transaction_date: string;
  description: string;
  amount: number;
  reference: string | null;
  status: "pending" | "matched" | "posted" | "ignored";
};

const formatDate = (value: string) => new Date(value).toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
const formatAmount = (value: number) => value.toLocaleString(undefined, { maximumFractionDigits: 2 });

const sha256Hex = async (file: File) => {
  const digest = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
};

const BooksBankImports = ({ organizationId, baseCurrency }: { organizationId: string; baseCurrency: string }) => {
  const { toast } = useToast();
  const [imports, setImports] = useState<BankImport[]>([]);
  const [loadingImports, setLoadingImports] = useState(true);
  const [selectedImportId, setSelectedImportId] = useState<string | null>(null);
  const [rows, setRows] = useState<BankImportRow[]>([]);
  const [uploading, setUploading] = useState(false);
  const [chosenCurrency, setChosenCurrency] = useState<string | null>(null);
  const statementCurrency = chosenCurrency ?? baseCurrency;

  const loadImports = useCallback(async () => {
    const { data, error } = await supabase
      .from("books_bank_imports")
      .select("id,file_name,currency_code,status,error_message,duplicate_rows_skipped,created_at")
      .eq("organization_id", organizationId)
      .order("created_at", { ascending: false });
    if (error) {
      toast({ title: "Bank imports could not load", description: error.message, variant: "destructive" });
    } else {
      setImports((data ?? []) as BankImport[]);
    }
    setLoadingImports(false);
  }, [organizationId, toast]);

  useEffect(() => {
    void loadImports();
  }, [loadImports]);

  const hasActiveImport = imports.some((item) => item.status === "pending" || item.status === "processing");
  useEffect(() => {
    if (!hasActiveImport) return;
    const timer = window.setInterval(() => void loadImports(), POLL_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [hasActiveImport, loadImports]);

  const selectedImport = imports.find((item) => item.id === selectedImportId);
  const selectedIsReady = selectedImport?.status === "ready" || selectedImport?.status === "completed";

  useEffect(() => {
    if (!selectedImportId || !selectedIsReady) {
      setRows([]);
      return;
    }
    let cancelled = false;
    void supabase
      .from("books_bank_import_rows")
      .select("id,transaction_date,description,amount,reference,status")
      .eq("organization_id", organizationId)
      .eq("import_id", selectedImportId)
      .order("transaction_date", { ascending: false })
      .range(0, ROW_LIMIT - 1)
      .then(({ data, error }) => {
        if (cancelled) return;
        if (error) {
          toast({ title: "Statement rows could not load", description: error.message, variant: "destructive" });
          return;
        }
        setRows((data ?? []) as BankImportRow[]);
      });
    return () => {
      cancelled = true;
    };
  }, [organizationId, selectedImportId, selectedIsReady, toast]);

  const uploadStatement = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    if (!file.name.toLowerCase().endsWith(".csv")) {
      toast({ title: "Choose a CSV file", description: "Export your bank statement as CSV and try again.", variant: "destructive" });
      return;
    }
    if (file.size > MAX_FILE_BYTES) {
      toast({ title: "File is too large", description: "Bank statement CSVs must be 5 MB or smaller.", variant: "destructive" });
      return;
    }

    setUploading(true);
    try {
      const { data: userData, error: authError } = await supabase.auth.getUser();
      if (authError || !userData.user) throw new Error("Your session could not be verified. Sign in again and retry.");

      const fileHash = await sha256Hex(file);
      const { data: duplicate, error: duplicateError } = await supabase
        .from("books_bank_imports")
        .select("file_name,created_at,status")
        .eq("organization_id", organizationId)
        .eq("file_sha256", fileHash)
        .neq("status", "failed")
        .limit(1)
        .maybeSingle();
      if (duplicateError) throw duplicateError;
      if (duplicate) {
        const stillProcessing = duplicate.status === "pending" || duplicate.status === "processing";
        toast({
          title: "Statement already imported",
          description: stillProcessing
            ? `${duplicate.file_name} is still being processed. If it stalls, it is cleared automatically and you can upload it again.`
            : `${duplicate.file_name} was uploaded on ${formatDate(duplicate.created_at)}.`,
          variant: "destructive",
        });
        return;
      }

      const uploaded = await uploadToB2(file, BANK_IMPORT_FOLDER);
      if (uploaded.error) throw new Error(uploaded.error);

      const { data: created, error } = await supabase
        .from("books_bank_imports")
        .insert({ organization_id: organizationId, file_name: file.name, storage_key: uploaded.filename, file_sha256: fileHash, currency_code: statementCurrency, uploaded_by: userData.user.id, status: "pending" })
        .select("id")
        .single();
      if (error) {
        if (error.code === "23505") throw new Error("This statement was just uploaded. Refresh the list to see it.");
        throw error;
      }

      toast({ title: "Bank statement uploaded", description: "Rows appear here once processing finishes." });
      setSelectedImportId(created.id);
      await loadImports();
    } catch (error) {
      toast({ title: "Bank statement upload failed", description: error instanceof Error ? error.message : "Please try again.", variant: "destructive" });
    } finally {
      setUploading(false);
    }
  };

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle>Upload bank statement</CardTitle>
          <p className="text-sm text-muted-foreground">Upload a CSV export from your bank. Each transaction is staged for review. Matching transactions to the ledger is not available yet.</p>
        </CardHeader>
        <CardContent className="space-y-3">
          <div className="space-y-1">
            <label htmlFor="bank-statement-currency" className="text-sm font-medium">Statement currency</label>
            <select id="bank-statement-currency" className="flex h-10 w-full rounded-md border border-input bg-background px-3 text-sm sm:w-56" value={statementCurrency} disabled={uploading} onChange={(event) => setChosenCurrency(event.target.value)}>
              {BOOKS_SUPPORTED_CURRENCIES.map((code) => <option key={code} value={code}>{code}</option>)}
            </select>
            <p className="text-xs text-muted-foreground">Every transaction in this statement is stored in this currency. Choose it before selecting the file.</p>
          </div>
          <Input type="file" accept=".csv,text/csv" disabled={uploading} onChange={(event) => void uploadStatement(event)} aria-label="Bank statement CSV" />
          {uploading && <p className="text-sm text-muted-foreground">Uploading statement…</p>}
        </CardContent>
      </Card>

      <Card className="overflow-hidden">
        <CardHeader className="flex flex-row items-center justify-between space-y-0 border-b bg-muted/20">
          <CardTitle>Imports</CardTitle>
          <Button type="button" variant="outline" size="sm" onClick={() => void loadImports()} disabled={loadingImports}>
            <RefreshCw className="mr-2 h-4 w-4" />Refresh
          </Button>
        </CardHeader>
        <CardContent className="p-0">
          {imports.length === 0 ? (
            <p className="p-6 text-sm text-muted-foreground">{loadingImports ? "Loading imports…" : "No bank statements uploaded yet."}</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[650px]">
                <thead>
                  <tr className="border-b bg-muted/30 text-left text-sm">
                    <th className="p-4 font-semibold">File</th>
                    <th className="p-4 font-semibold">Uploaded</th>
                    <th className="p-4 font-semibold">Status</th>
                    <th className="p-4 font-semibold"><span className="sr-only">Actions</span></th>
                  </tr>
                </thead>
                <tbody>
                  {imports.map((item) => (
                    <tr key={item.id} className="border-b">
                      <td className="p-4">{item.file_name} <span className="text-xs text-muted-foreground">· {item.currency_code}</span></td>
                      <td className="p-4 text-sm">{formatDate(item.created_at)}</td>
                      <td className="p-4">
                        <Badge variant={item.status === "failed" ? "destructive" : item.status === "ready" ? "default" : "outline"}>{item.status}</Badge>
                        {item.status === "failed" && item.error_message && <p className="mt-1 text-xs text-destructive">{item.error_message}</p>}
                        {item.duplicate_rows_skipped > 0 && <p className="mt-1 text-xs text-muted-foreground">{item.duplicate_rows_skipped} transactions already imported from another statement were skipped.</p>}
                      </td>
                      <td className="p-4 text-right">
                        <Button type="button" variant="ghost" size="sm" onClick={() => setSelectedImportId(item.id)} disabled={item.status !== "ready" && item.status !== "completed"}>View rows</Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </CardContent>
      </Card>

      {selectedImport && (
        <Card className="overflow-hidden">
          <CardHeader className="border-b bg-muted/20">
            <CardTitle>Rows · {selectedImport.file_name}</CardTitle>
            {rows.length === ROW_LIMIT && <p className="text-sm text-muted-foreground">Showing the first {ROW_LIMIT} rows.</p>}
          </CardHeader>
          <CardContent className="p-0">
            {rows.length === 0 ? (
              <p className="p-6 text-sm text-muted-foreground">This statement has no rows.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[650px]">
                  <thead>
                    <tr className="border-b bg-muted/30 text-left text-sm">
                      <th className="p-4 font-semibold">Date</th>
                      <th className="p-4 font-semibold">Description</th>
                      <th className="p-4 font-semibold">Reference</th>
                      <th className="p-4 text-right font-semibold">Amount ({selectedImport.currency_code})</th>
                      <th className="p-4 font-semibold">Status</th>
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((row) => (
                      <tr key={row.id} className="border-b">
                        <td className="p-4 text-sm">{new Date(`${row.transaction_date}T12:00:00`).toLocaleDateString("en-GB")}</td>
                        <td className="p-4">{row.description}</td>
                        <td className="p-4 font-mono text-xs">{row.reference || "—"}</td>
                        <td className="p-4 text-right">{formatAmount(Number(row.amount))}</td>
                        <td className="p-4"><Badge variant="outline">{row.status}</Badge></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </CardContent>
        </Card>
      )}
    </div>
  );
};

export default BooksBankImports;
