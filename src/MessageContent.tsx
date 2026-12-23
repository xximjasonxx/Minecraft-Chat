import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { Message } from "./types";

function safeLink(url: string): string | undefined {
  if (!/^https?:\/\//i.test(url) || /[\u0000-\u0020\u007f]/.test(url)) return;
  try {
    const parsed = new URL(url);
    if (!parsed.username && !parsed.password) return parsed.href;
  } catch {
    // Malformed model-generated URLs remain plain text.
  }
}

export function MessageContent({ message, busy = false }: { message: Pick<Message, "role" | "content">; busy?: boolean }) {
  if (!message.content) {
    return <p>{busy ? <span className="typing-indicator"><i /><i /><i /></span> : ""}</p>;
  }
  if (message.role !== "assistant") return <p>{message.content}</p>;

  return <div className="message-markdown">
    <Markdown
      skipHtml
      remarkPlugins={[remarkGfm]}
      urlTransform={safeLink}
      components={{
        a: ({ href, children }) => href
          ? <a href={href} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">{children}</a>
          : <>{children}</>,
        img: ({ alt }) => <span>{alt}</span>,
        table: ({ children }) => <div className="markdown-table" role="region" aria-label="Response table" tabIndex={0}><table>{children}</table></div>,
      }}
    >{message.content}</Markdown>
  </div>;
}
