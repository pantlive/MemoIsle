import "./styles/sync-storage.css";
import { highlightSegments } from "./searchHighlight";

/** 按关键词高亮一段文本；没有关键词时原样输出。 */
export default function HighlightedText({
  text,
  tokens,
  className = "search-mark",
}: {
  text: string;
  tokens: readonly string[];
  className?: string;
}) {
  if (tokens.length === 0) return <>{text}</>;
  return <>
    {highlightSegments(text, tokens).map((segment, index) => segment.match
      ? <mark className={className} key={index}>{segment.text}</mark>
      : <span key={index}>{segment.text}</span>)}
  </>;
}
