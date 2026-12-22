import { Fragment, type ReactNode } from "react";

import { cn } from "@/lib/utils";

function inline(text: string): ReactNode[] {
  return text.split(/(\*\*[^*]+\*\*|\*[^*\s][^*]*\*|`[^`]+`)/g).map((part, i) => {
    if (part.length > 4 && part.startsWith("**") && part.endsWith("**")) {
      return (
        <strong key={i} className="font-semibold">
          {part.slice(2, -2)}
        </strong>
      );
    }
    if (part.length > 2 && part.startsWith("*") && part.endsWith("*")) {
      return <em key={i}>{part.slice(1, -1)}</em>;
    }
    if (part.length > 2 && part.startsWith("`") && part.endsWith("`")) {
      return <Fragment key={i}>{part.slice(1, -1)}</Fragment>;
    }
    return <Fragment key={i}>{part}</Fragment>;
  });
}

type MarkdownBlock =
  | { kind: "p"; text: string }
  | { kind: "h"; text: string }
  | { kind: "ul"; items: string[] }
  | { kind: "ol"; items: string[] };

/** Short assistant prose: bold, italics, headings and lists. No HTML. */
export function AssistantMarkdown({
  text,
  className,
}: {
  text: string;
  className?: string;
}) {
  const blocks: MarkdownBlock[] = [];
  let open = false;
  for (const raw of text.replace(/\r/g, "").split("\n")) {
    const line = raw.trim();
    const last = blocks.at(-1);
    const heading = line.match(/^#{1,4}\s+(.*)$/);
    const bullet = line.match(/^[-*•]\s+(.*)$/);
    const numbered = line.match(/^\d+[.)]\s+(.*)$/);
    if (!line) {
      open = false;
    } else if (heading) {
      blocks.push({ kind: "h", text: heading[1]! });
      open = false;
    } else if (bullet || numbered) {
      const kind = bullet ? "ul" : "ol";
      const item = (bullet ?? numbered)![1]!;
      if (last?.kind === kind) last.items.push(item);
      else blocks.push({ kind, items: [item] });
      open = false;
    } else if (open && last?.kind === "p") {
      last.text += ` ${line}`;
    } else {
      blocks.push({ kind: "p", text: line });
      open = true;
    }
  }

  return (
    <div className={cn("space-y-2.5 text-[15px] leading-relaxed", className)}>
      {blocks.map((b, i) => {
        if (b.kind === "p") return <p key={i}>{inline(b.text)}</p>;
        if (b.kind === "h") {
          return (
            <p key={i} className="font-semibold">
              {inline(b.text)}
            </p>
          );
        }
        const Tag = b.kind;
        return (
          <Tag
            key={i}
            className={cn(
              "space-y-1 pl-5",
              b.kind === "ol" ? "list-decimal" : "list-disc",
            )}
          >
            {b.items.map((item, j) => (
              <li key={j}>{inline(item)}</li>
            ))}
          </Tag>
        );
      })}
    </div>
  );
}
