import { searchMessages, type SearchResult } from "@/services/db/search";
import { askInbox as callAskInbox } from "./aiService";
import { getDateLocale, translate } from "@/i18n";

/**
 * Extract key search terms from a natural language question.
 * Uses simple heuristic: remove common stop words and question words.
 */
function extractSearchTerms(question: string): string {
  const stopWords = new Set([
    "a", "an", "the", "is", "are", "was", "were", "be", "been", "being",
    "have", "has", "had", "do", "does", "did", "will", "would", "could",
    "should", "may", "might", "shall", "can", "need", "dare", "ought",
    "used", "to", "of", "in", "for", "on", "with", "at", "by", "from",
    "as", "into", "through", "during", "before", "after", "above", "below",
    "between", "out", "off", "over", "under", "again", "further", "then",
    "once", "here", "there", "when", "where", "why", "how", "what", "which",
    "who", "whom", "this", "that", "these", "those", "am", "about", "up",
    "my", "me", "i", "we", "our", "you", "your", "he", "she", "it", "they",
    "them", "his", "her", "its", "and", "but", "or", "nor", "not", "so",
    "very", "just", "also", "any", "each", "every", "all", "both", "few",
    "more", "most", "some", "such", "no", "only", "own", "same", "than",
    "too", "if", "tell", "know", "find", "get", "got",
    "là", "gì", "nào", "của", "cho", "tôi", "mình", "ai", "bao", "nhiêu",
    "khi", "đâu", "không", "nhé", "về", "trong", "có", "đã", "đang", "sẽ",
    "những", "các", "này", "đó", "với", "tìm", "hỏi", "xem",
  ]);

  return question
    .replace(/[?!.,;:'"]/g, "")
    .split(/\s+/)
    .filter((word) => !stopWords.has(word.toLowerCase()) && word.length > 1)
    .join(" ");
}

export interface AskInboxResult {
  answer: string;
  sourceMessages: SearchResult[];
}

/**
 * Answer a natural language question by searching the user's inbox
 * and using AI to synthesize an answer from the results.
 */
export async function askMyInbox(
  question: string,
  accountId: string,
): Promise<AskInboxResult> {
  // Extract search terms
  const terms = extractSearchTerms(question);
  if (!terms.trim()) {
    return {
      answer: translate("ai.askInboxNeedMore"),
      sourceMessages: [],
    };
  }

  // Search messages using existing FTS
  const results = await searchMessages(terms, accountId, 15);

  if (results.length === 0) {
    return {
      answer: translate("ai.askInboxNoResults"),
      sourceMessages: [],
    };
  }

  const locale = getDateLocale();
  // Format context for AI
  const context = results
    .map((r) => {
      const date = new Date(r.date).toLocaleDateString(locale, {
        month: "short",
        day: "numeric",
        year: "numeric",
      });
      const from = r.from_name
        ? `${r.from_name} <${r.from_address}>`
        : (r.from_address ?? "Unknown");
      return `[Message ID: ${r.message_id}]\nFrom: ${from}\nDate: ${date}\nSubject: ${r.subject ?? "(no subject)"}\nPreview: ${r.snippet ?? ""}`;
    })
    .join("\n---\n");

  // Call AI
  const answer = await callAskInbox(question, accountId, context);

  return { answer, sourceMessages: results };
}
