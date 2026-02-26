"use client";

import { useState, useRef, useEffect } from "react";

interface EvaluateResult {
  fitDecision: "apply" | "skip" | "maybe";
  successProbability: number;
  combinedScore?: number;
  pickedTrack: string;
  companyName: string;
  missingKeywords: string[];
  desireDecision: "want" | "neutral" | "avoid";
  desireScore: number;
  requirements: { label: string; met: boolean }[];
  niceToHaves: { label: string; met: boolean }[];
  responsibilityScore?: number;
  qualificationScore?: number;
  niceToHaveScore?: number;
  responsibilityItems?: { label: string; met: boolean; score: number }[];
  qualificationItems?: { label: string; met: boolean; score?: number }[];
  niceToHaveItems?: { label: string; met: boolean; score?: number }[];
  desireBreakdown?: {
    category: string;
    score: number;
    value?: string;
    status: "positive" | "neutral" | "negative";
  }[];
  /** One-sentence honest ChatGPT analysis of profile vs JD. */
  profileVsJdAnalysis?: string;
}

interface GenerateResult {
  pdfUrl: string;
  jsonUrl: string;
  pickedTrack: string;
  companyName: string;
}

const MIN_JD_LENGTH = 50;

function desireInterpretation(decision: string, score: number): string {
  if (decision === "want" || score >= 0.67) return "Strong intrinsic interest";
  if (decision === "avoid" || score < 0.45) return "Low long-term interest";
  return "Moderate alignment";
}

function DesireHeartMeter({ score }: { score: number }) {
  const fill = Math.min(1, Math.max(0, score)) * 5;
  const hearts: ("full" | "half" | "empty")[] = [];
  for (let i = 0; i < 5; i++) {
    const remainder = fill - i;
    hearts.push(remainder >= 1 ? "full" : remainder >= 0.5 ? "half" : "empty");
  }
  return (
    <span style={{ display: "inline-flex", gap: "0.15rem", alignItems: "center" }}>
      {hearts.map((state, i) => (
        <span
          key={i}
          style={{
            position: "relative",
            display: "inline-block",
            width: "1.1em",
            height: "1.1em",
            fontSize: "1.25rem",
          }}
        >
          <span style={{ color: "#ddd", position: "absolute" }} aria-hidden>♥</span>
          {state === "full" && <span style={{ color: "#dc3545", position: "absolute" }}>♥</span>}
          {state === "half" && (
            <span
              style={{
                position: "absolute",
                left: 0,
                top: 0,
                width: "50%",
                overflow: "hidden",
                color: "#dc3545",
              }}
              aria-hidden
            >
              ♥
            </span>
          )}
        </span>
      ))}
    </span>
  );
}

export default function Home() {
  const [jobDescription, setJobDescription] = useState("");
  const [evaluateLoading, setEvaluateLoading] = useState(false);
  const [evaluateProgress, setEvaluateProgress] = useState<{ percent: number; label: string }>({ percent: 0, label: "" });
  const [generateLoading, setGenerateLoading] = useState(false);
  const [evaluateResult, setEvaluateResult] = useState<EvaluateResult | null>(
    null
  );
  const [generateResult, setGenerateResult] = useState<GenerateResult | null>(
    null
  );
  const [error, setError] = useState<string | null>(null);

  const disabled = jobDescription.trim().length < MIN_JD_LENGTH;

  const progressTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    return () => {
      if (progressTimerRef.current) clearInterval(progressTimerRef.current);
    };
  }, []);

  async function handleEvaluate() {
    setError(null);
    setEvaluateResult(null);
    const progressLabels = [
      "Reading the job description",
      "Identifying key responsibilities",
      "Identifying qualifications",
      "Identifying nice to have",
      "Evaluating profile vs JD",
      "Comparing to your resume",
      "Scoring requirements match",
      "Evaluating desire for this opportunity",
      "Computing fit",
      "Almost done…",
    ];
    let labelIndex = 0;
    setEvaluateProgress({ percent: 5, label: progressLabels[0]! });
    setEvaluateLoading(true);

    progressTimerRef.current = setInterval(() => {
      labelIndex = (labelIndex + 1) % progressLabels.length;
      setEvaluateProgress((prev) => ({
        percent: Math.min(95, prev.percent + 3),
        label: progressLabels[labelIndex]!,
      }));
    }, 500);

    try {
      const res = await fetch("/api/evaluate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jobDescription: jobDescription.trim() }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Evaluate failed");
      setEvaluateProgress({ percent: 100, label: "Done" });
      setEvaluateResult(data);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Evaluate failed");
    } finally {
      if (progressTimerRef.current) {
        clearInterval(progressTimerRef.current);
        progressTimerRef.current = null;
      }
      setEvaluateLoading(false);
    }
  }

  async function handleGenerate() {
    setError(null);
    setGenerateResult(null);
    setGenerateLoading(true);
    try {
      const res = await fetch("/api/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ jobDescription: jobDescription.trim() }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Generate failed");
      setGenerateResult(data);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Generate failed");
    } finally {
      setGenerateLoading(false);
    }
  }

  return (
    <div className="container">
      <h1>Resume Tailor</h1>
      <p style={{ color: "#666", marginBottom: "1rem" }}>
        Paste a job description below. Evaluate to see fit, or Generate to create
        a tailored PDF.
      </p>

      <textarea
        className="textarea"
        placeholder="Paste job description here (min 50 characters)..."
        value={jobDescription}
        onChange={(e) => setJobDescription(e.target.value)}
        rows={12}
      />

      <div className="buttons">
        <button
          className="btn btn-primary"
          disabled={disabled || evaluateLoading}
          onClick={handleEvaluate}
          style={evaluateLoading ? { opacity: 0.7 } : undefined}
        >
          {evaluateLoading ? "Evaluating…" : "Evaluate"}
        </button>
        <button
          className="btn btn-secondary"
          disabled={disabled || generateLoading}
          onClick={handleGenerate}
          style={generateLoading ? { opacity: 0.7 } : undefined}
        >
          {generateLoading ? "Generating…" : "Generate PDF"}
        </button>
      </div>

      {jobDescription.trim().length > 0 && jobDescription.trim().length < MIN_JD_LENGTH && (
        <p style={{ color: "#888", fontSize: "0.9rem", marginTop: "0.5rem" }}>
          Add at least {MIN_JD_LENGTH - jobDescription.trim().length} more
          characters to enable buttons.
        </p>
      )}

      {evaluateLoading && (
        <div className="card" style={{ marginTop: "1rem" }}>
          <div style={{ fontSize: "0.9rem", fontWeight: 600, marginBottom: "0.5rem" }}>
            Evaluating…
          </div>
          <div
            style={{
              height: "8px",
              backgroundColor: "#e9ecef",
              borderRadius: 4,
              overflow: "hidden",
            }}
          >
            <div
              style={{
                height: "100%",
                width: `${evaluateProgress.percent}%`,
                backgroundColor: "#0d6efd",
                borderRadius: 4,
                transition: "width 0.3s ease",
              }}
            />
          </div>
          <div style={{ fontSize: "0.85rem", color: "#555", marginTop: "0.5rem" }}>
            {evaluateProgress.label}
          </div>
        </div>
      )}

      {error && (
        <div
          className="card"
          style={{ borderColor: "#dc3545", background: "#f8d7da" }}
        >
          {error}
        </div>
      )}

      {evaluateResult && (
        <div className="card">
          <h2>Evaluate Result</h2>
          <div>
            <span
              className={`decision-badge decision-${evaluateResult.fitDecision}`}
            >
              {evaluateResult.fitDecision.toUpperCase()}
            </span>
          </div>
          {evaluateResult.profileVsJdAnalysis && (
            <p style={{ marginTop: "0.75rem", fontStyle: "italic", color: "#444", fontSize: "0.95rem" }}>
              {evaluateResult.profileVsJdAnalysis}
            </p>
          )}
          <div style={{ display: "flex", gap: "1.75rem", marginTop: "1rem", flexWrap: "wrap" }}>
            {/* Success column */}
            <div style={{ flex: "7 1 0", minWidth: 0 }}>
              <div style={{ fontSize: "0.85rem", fontWeight: 600, marginBottom: "0.2rem" }}>
                Success
              </div>
              <div className="probability" style={{ fontSize: "1.25rem", fontWeight: 600 }}>
                {(evaluateResult.successProbability * 100).toFixed(0)}%
              </div>

              <div style={{ marginTop: "0.75rem" }}>
                <div style={{ fontSize: "0.85rem", fontWeight: 600, marginBottom: "0.2rem" }}>
                  Key responsibilities
                  {evaluateResult.responsibilityScore != null && (
                    <span style={{ fontWeight: 500, color: "#555", marginLeft: "0.35rem" }}>
                      ({(evaluateResult.responsibilityScore * 100).toFixed(0)}%)
                    </span>
                  )}
                </div>
                {(evaluateResult.responsibilityItems?.length ?? 0) > 0 ? (
                  <ul className="reasons-list" style={{ marginTop: "0.25rem", marginBottom: 0 }}>
                    {evaluateResult.responsibilityItems!.map((item, i) => (
                      <li
                        key={i}
                        style={{
                          display: "flex",
                          justifyContent: "space-between",
                          gap: "0.5rem",
                          alignItems: "baseline",
                        }}
                      >
                        <div style={{ flex: "1 1 auto" }}>
                          <span
                            style={{
                              color: item.met ? "#198754" : "#dc3545",
                              marginRight: "0.35rem",
                              fontWeight: 600,
                            }}
                          >
                            {item.met ? "✓" : "✕"}
                          </span>
                          {item.label}
                        </div>
                        <div style={{ fontSize: "0.8rem", color: "#555", whiteSpace: "nowrap" }}>
                          {Math.round(item.score ?? (item.met ? 100 : 0))}%
                        </div>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p style={{ marginTop: "0.25rem", marginBottom: 0, color: "#888", fontSize: "0.9rem" }}>
                    No key responsibilities detected.
                  </p>
                )}
              </div>

              <div style={{ marginTop: "0.75rem" }}>
                <div style={{ fontSize: "0.85rem", fontWeight: 600, marginBottom: "0.2rem" }}>
                  Qualifications / requirements
                  {evaluateResult.qualificationScore != null && (
                    <span style={{ fontWeight: 500, color: "#555", marginLeft: "0.35rem" }}>
                      ({(evaluateResult.qualificationScore * 100).toFixed(0)}%)
                    </span>
                  )}
                </div>
                {(evaluateResult.qualificationItems?.length ?? 0) > 0 ? (
                  <ul className="reasons-list" style={{ marginTop: "0.25rem", marginBottom: 0 }}>
                    {evaluateResult.qualificationItems!.map((item, i) => (
                      <li
                        key={i}
                        style={{
                          display: "flex",
                          justifyContent: "space-between",
                          gap: "0.5rem",
                          alignItems: "baseline",
                        }}
                      >
                        <div style={{ flex: "1 1 auto" }}>
                          <span
                            style={{
                              color: item.met ? "#198754" : "#dc3545",
                              marginRight: "0.35rem",
                              fontWeight: 600,
                            }}
                          >
                            {item.met ? "✓" : "✕"}
                          </span>
                          {item.label}
                        </div>
                        <div style={{ fontSize: "0.8rem", color: "#555", whiteSpace: "nowrap" }}>
                          {Math.round(item.score ?? (item.met ? 100 : 0))}%
                        </div>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p style={{ marginTop: "0.25rem", marginBottom: 0, color: "#888", fontSize: "0.9rem" }}>
                    No qualifications detected.
                  </p>
                )}
              </div>

              <div style={{ marginTop: "0.75rem" }}>
                <div style={{ fontSize: "0.85rem", fontWeight: 600, marginBottom: "0.2rem" }}>
                  Nice to have
                  {evaluateResult.niceToHaveScore != null && (
                    <span style={{ fontWeight: 500, color: "#555", marginLeft: "0.35rem" }}>
                      ({(evaluateResult.niceToHaveScore * 100).toFixed(0)}%)
                    </span>
                  )}
                </div>
                {(evaluateResult.niceToHaveItems?.length ?? 0) > 0 ? (
                  <ul className="reasons-list" style={{ marginTop: "0.25rem", marginBottom: 0 }}>
                    {evaluateResult.niceToHaveItems!.map((item, i) => (
                      <li
                        key={i}
                        style={{
                          display: "flex",
                          justifyContent: "space-between",
                          gap: "0.5rem",
                          alignItems: "baseline",
                        }}
                      >
                        <div style={{ flex: "1 1 auto" }}>
                          <span
                            style={{
                              color: item.met ? "#198754" : "#dc3545",
                              marginRight: "0.35rem",
                              fontWeight: 600,
                            }}
                          >
                            {item.met ? "✓" : "✕"}
                          </span>
                          {item.label}
                        </div>
                        <div style={{ fontSize: "0.8rem", color: "#555", whiteSpace: "nowrap" }}>
                          {Math.round(item.score ?? (item.met ? 100 : 0))}%
                        </div>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p style={{ marginTop: "0.25rem", marginBottom: 0, color: "#888", fontSize: "0.9rem" }}>
                    No nice-to-have items detected.
                  </p>
                )}
              </div>

              {evaluateResult.missingKeywords.length > 0 && (
                <div style={{ marginTop: "0.75rem" }}>
                  <strong>Missing keywords:</strong>
                  <div className="chips">
                    {evaluateResult.missingKeywords.map((k, i) => (
                      <span key={i} className="chip">
                        {k}
                      </span>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* Desire column */}
            <div style={{ flex: "3 1 0", minWidth: 0 }}>
              <div style={{ fontSize: "0.85rem", fontWeight: 600, marginBottom: "0.2rem" }}>
                Desire
              </div>
              <div style={{ fontSize: "1.25rem" }}>
                <DesireHeartMeter score={evaluateResult.desireScore ?? 0.5} />
              </div>
              <div style={{ fontSize: "0.8rem", color: "#555", marginTop: "0.15rem" }}>
                {String(evaluateResult.desireDecision ?? "neutral").charAt(0).toUpperCase() +
                  String(evaluateResult.desireDecision ?? "neutral").slice(1)}
              </div>
              <div style={{ fontSize: "0.8rem", color: "#555", marginTop: "0.1rem" }}>
                {desireInterpretation(
                  evaluateResult.desireDecision ?? "neutral",
                  evaluateResult.desireScore ?? 0.5
                )}
              </div>

              <div style={{ marginTop: "0.75rem" }}>
                <div style={{ fontSize: "0.9rem", color: "#333" }}>
                  <div>
                    <strong>Company:</strong> {evaluateResult.companyName || "Unknown"}
                  </div>
                  <div>
                    <strong>Track:</strong> {evaluateResult.pickedTrack}
                  </div>
                </div>
              </div>

              {Array.isArray(evaluateResult.desireBreakdown) &&
                evaluateResult.desireBreakdown.length > 0 && (
                  <div style={{ marginTop: "0.75rem" }}>
                    <div style={{ fontSize: "0.85rem" }}>
                      {evaluateResult.desireBreakdown.map((item) => {
                        const labelMap: Record<string, string> = {
                          domain: "Product / domain",
                          stage: "Company size / stage",
                          role_type: "Role",
                          compensation: "Salary range",
                          remote: "Remote / location",
                          culture_values: "Culture / values",
                          schedule: "Schedule",
                          tech_stack: "Tech stack",
                          travel: "Travel",
                        };
                        const label = labelMap[item.category] ?? item.category;
                        const value = (item.value && String(item.value).trim()) || "Unknown";
                        return (
                          <div key={item.category} style={{ marginTop: "0.35rem" }}>
                            <span style={{ fontWeight: 600, color: "#333" }}>{label}:</span>{" "}
                            <span style={{ color: "#555" }}>{value}</span>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                )}

            </div>
          </div>
        </div>
      )}

      {generateResult && (
        <div className="card">
          <h2>Generated</h2>
          <div>
            <strong>Company:</strong> {generateResult.companyName}
          </div>
          <div>
            <strong>Track:</strong> {generateResult.pickedTrack}
          </div>
          <div className="links">
            <a href={generateResult.pdfUrl} download target="_blank" rel="noreferrer">
              Download PDF
            </a>
            <a href={generateResult.jsonUrl} download target="_blank" rel="noreferrer">
              Download JSON
            </a>
          </div>
        </div>
      )}
    </div>
  );
}
