const STOP = new Set([
    "a","an","the","and","or","to","of","in","on","for","with","as","by","from","at",
    "is","are","was","were","be","been","being","this","that","these","those",
    "you","your","we","our","they","their","it","its",
  ]);
  
  function stemLite(w: string) {
    // very light stemming so common suffix variants match (engineer/engineering, system/systems)
    if (w.endsWith("ing") && w.length > 5) return w.slice(0, -3);
    if (w.endsWith("ers") && w.length > 5) return w.slice(0, -3);
    if (w.endsWith("er") && w.length > 4) return w.slice(0, -2);
    if (w.endsWith("ed") && w.length > 4) return w.slice(0, -2);
    if (w.endsWith("ment") && w.length > 5) return w.slice(0, -4);
    if (w.endsWith("tion") && w.length > 5) return w.slice(0, -3) + "t";
    if (w.endsWith("ions") && w.length > 5) return w.slice(0, -4) + "t";
    if (w.endsWith("s") && w.length > 3) return w.slice(0, -1);
    return w;
  }
  
  export function tokenize(text: string): string[] {
    return (text || "")
      .toLowerCase()
      .replace(/[^a-z0-9\+\-\. ]+/g, " ")
      .split(/\s+/)
      .map(stemLite)
      .filter(t => t.length >= 3 && !STOP.has(t));
  }
  
  export function toTokenSet(text: string): Set<string> {
    return new Set(tokenize(text));
  }