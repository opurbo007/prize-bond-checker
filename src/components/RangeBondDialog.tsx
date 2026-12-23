"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  analyzeRanges,
  isRangeSavable,
  normalizeSerialInput,
  type RangeRow,
} from "@/lib/bondNumbers";

interface RangeBondDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  existingNumbers?: string[];
  onSave: (numbers: string[]) => Promise<{ added: number; skipped: number }>;
  disabled?: boolean;
}

export default function RangeBondDialog({
  open,
  onOpenChange,
  existingNumbers = [],
  onSave,
  disabled,
}: RangeBondDialogProps) {
  const counter = useRef(0);
  const makeRow = (): RangeRow => ({
    id: `range-${++counter.current}`,
    from: "",
    to: "",
  });

  const [rows, setRows] = useState<RangeRow[]>([makeRow()]);
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState<{ added: number; skipped: number } | null>(
    null,
  );

  useEffect(() => {
    if (open) {
      setRows([makeRow()]);
      setResult(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const analysis = useMemo(
    () => analyzeRanges(rows, existingNumbers),
    [rows, existingNumbers],
  );

  const updateRow = (id: string, field: "from" | "to", raw: string) => {
    const value = normalizeSerialInput(raw);
    setRows((prev) =>
      prev.map((row) => (row.id === id ? { ...row, [field]: value } : row)),
    );
  };

  const addRow = () => {
    setRows((prev) => [...prev, makeRow()]);
  };

  const removeRow = (id: string) => {
    setRows((prev) => {
      if (prev.length === 1) return prev;
      return prev.filter((row) => row.id !== id);
    });
  };

  const handleSave = async () => {
    if (!isRangeSavable(analysis) || saving) return;
    setSaving(true);
    try {
      const res = await onSave(analysis.uniqueNumbers);
      if (res.added > 0 || res.skipped > 0) {
        setResult(res);
        setRows([makeRow()]);
      }
    } catch (err) {
      console.error("Failed to save ranges", err);
    } finally {
      setSaving(false);
    }
  };

  const canSave = isRangeSavable(analysis) && !saving && !disabled;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Add Bond Number Ranges</DialogTitle>
          <DialogDescription>
            Enter 7-digit From and To values (Bangla or English digits). Both
            ends are inclusive.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3">
          {rows.map((row, index) => {
            const rowAnalysis = analysis.rows.find((r) => r.id === row.id);
            return (
              <div key={row.id} className="space-y-1">
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_1fr_auto] sm:items-center">
                  <Input
                    value={row.from}
                    onChange={(e) => updateRow(row.id, "from", e.target.value)}
                    inputMode="numeric"
                    autoComplete="off"
                    placeholder="From (e.g. 9575100)"
                    aria-label={`Range ${index + 1} from`}
                  />
                  <Input
                    value={row.to}
                    onChange={(e) => updateRow(row.id, "to", e.target.value)}
                    inputMode="numeric"
                    autoComplete="off"
                    placeholder="To (e.g. 9575150)"
                    aria-label={`Range ${index + 1} to`}
                  />
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    onClick={() => removeRow(row.id)}
                    disabled={rows.length === 1 || saving}
                    aria-label={`Remove range ${index + 1}`}
                    title="Remove range"
                    className="text-red-600 hover:text-red-700 hover:bg-red-50"
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                </div>

                {rowAnalysis?.error ? (
                  <p className="text-xs text-red-600">{rowAnalysis.error}</p>
                ) : rowAnalysis && rowAnalysis.count > 0 ? (
                  <p className="text-xs text-muted-foreground">
                    {rowAnalysis.count.toLocaleString()} number
                    {rowAnalysis.count === 1 ? "" : "s"}
                    {rowAnalysis.overlapCount > 0
                      ? ` (${rowAnalysis.overlapCount.toLocaleString()} overlap with earlier rows)`
                      : ""}
                  </p>
                ) : null}
              </div>
            );
          })}

          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={addRow}
            disabled={saving}
            className="gap-1"
          >
            <Plus className="h-4 w-4" />
            Add another range
          </Button>
        </div>

        <div className="rounded-md border bg-muted/40 p-3 text-sm space-y-1">
          <div className="flex justify-between">
            <span>Total unique numbers</span>
            <span className="font-semibold">
              {analysis.uniqueCount.toLocaleString()}
            </span>
          </div>
          <div className="flex justify-between text-muted-foreground">
            <span>Already saved (will skip)</span>
            <span>{analysis.existingCount.toLocaleString()}</span>
          </div>
          <div className="flex justify-between">
            <span>Will add</span>
            <span className="font-semibold text-green-700">
              {analysis.newCount.toLocaleString()}
            </span>
          </div>
        </div>

        {result && (
          <div className="rounded-md border border-green-300 bg-green-50 p-3 text-sm text-green-800">
            Added <strong>{result.added}</strong> bond
            {result.added === 1 ? "" : "s"}, skipped{" "}
            <strong>{result.skipped}</strong> duplicate
            {result.skipped === 1 ? "" : "s"}.
          </div>
        )}

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={saving}
          >
            Close
          </Button>
          <Button type="button" onClick={handleSave} disabled={!canSave}>
            {saving
              ? "Saving..."
              : `Save ${analysis.newCount.toLocaleString()} bond${
                  analysis.newCount === 1 ? "" : "s"
                }`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
