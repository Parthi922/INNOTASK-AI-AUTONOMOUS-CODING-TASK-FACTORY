import React from "react";

export function DiffViewer({ patch }: { patch: string }) {
  const lines = (patch || "").split("\n");
  return (
    <div className="overflow-x-auto rounded-lg border border-slate-800 bg-[#050811] font-mono text-xs leading-relaxed">
      {lines.map((line, idx) => {
        let rowCls = "text-slate-300";
        if (line.startsWith("+++") || line.startsWith("---")) {
          rowCls = "bg-slate-900/90 text-slate-200 font-semibold";
        } else if (line.startsWith("@@")) {
          rowCls = "bg-blue-950/40 text-blue-300";
        } else if (line.startsWith("+")) {
          rowCls = "bg-emerald-950/35 text-emerald-300";
        } else if (line.startsWith("-")) {
          rowCls = "bg-rose-950/35 text-rose-300";
        } else if (line.startsWith("diff --git")) {
          rowCls = "bg-slate-900 text-violet-300 font-semibold border-t border-slate-800";
        }
        return (
          <div key={idx} className={`flex px-3 py-0.5 whitespace-pre ${rowCls}`}>
            <span className="w-10 shrink-0 select-none text-right pr-3 text-slate-600 tabular-nums">
              {idx + 1}
            </span>
            <span className="flex-1">{line || " "}</span>
          </div>
        );
      })}
    </div>
  );
}
