import { describe, expect, it, vi } from "vitest";
import { causeOfStop, diagnosisBehind, neededFromPerson } from "../src/stop-cause.ts";

const DIAGNOSIS = "The two rules disagree.\nSummary: Hai quy tắc trái nhau. Cần chọn một. Câu thứ ba thừa.\nNeeded: Chọn quy tắc A hoặc B.\nDiagnosis: spec";
const diagnosed = { diagnosisNote: "The two rules disagree.", failureSummary: "Tóm tắt đã lưu.", failureReason: "spec: The two rules disagree." };
const undiagnosed = { ...diagnosed, diagnosisNote: null };
const noSummary = async () => null;

describe("causeOfStop", () => {
  it("takes the first two sentences of the diagnosis's summary", async () => {
    expect(await causeOfStop({ task: diagnosed, diagnosis: DIAGNOSIS, summarize: noSummary })).toBe("Hai quy tắc trái nhau. Cần chọn một.");
  });

  it("ignores a diagnosis left over from before the task was reopened", async () => {
    expect(await causeOfStop({ task: undiagnosed, diagnosis: DIAGNOSIS, summarize: noSummary })).toBe("Tóm tắt đã lưu.");
  });

  it("ignores the diagnosis of an earlier stop when the latest stop has another reason", async () => {
    expect(await causeOfStop({ task: { ...diagnosed, failureReason: "The run crashed" }, diagnosis: DIAGNOSIS, summarize: noSummary })).toBe("Tóm tắt đã lưu.");
  });

  it("asks for a plain summary of the saved reason when none is saved", async () => {
    const summarize = vi.fn(async () => "Máy chủ không trả lời.");

    expect(await causeOfStop({ task: { ...undiagnosed, failureSummary: null }, diagnosis: null, summarize })).toBe("Máy chủ không trả lời.");
    expect(summarize).toHaveBeenCalledWith("spec: The two rules disagree.");
  });

  it.each([["gives nothing", noSummary], ["fails", async () => Promise.reject(new Error("timeout"))]])("quotes the first line of the saved reason, without its kind, when the summarizer %s", async (_name, summarize) => {
    const task = { diagnosisNote: null, failureSummary: null, failureReason: "code: Two checks still fail\nmore detail" };

    expect(await causeOfStop({ task, diagnosis: null, summarize })).toBe('Task dừng với lý do đã lưu: "Two checks still fail"');
  });

  it("says so when no reason was saved", async () => {
    expect(await causeOfStop({ task: { diagnosisNote: null, failureSummary: null, failureReason: null }, diagnosis: null, summarize: noSummary })).toBe("Task dừng mà không lưu lý do.");
  });

  it("keeps the cause within 400 characters", async () => {
    const cause = await causeOfStop({ task: { diagnosisNote: null, failureSummary: null, failureReason: "x".repeat(900) }, diagnosis: null, summarize: noSummary });

    expect(cause).toHaveLength(400);
    expect(cause.endsWith('…"')).toBe(true);
  });
});

describe("neededFromPerson", () => {
  it("prefers the worker's answer, then what the diagnosis needs", () => {
    expect(neededFromPerson({ diagnosis: DIAGNOSIS, decision: "Chọn A." })).toBe("Chọn A.");
    expect(neededFromPerson({ diagnosis: DIAGNOSIS, decision: null })).toBe("Chọn quy tắc A hoặc B.");
  });

  it("uses an earlier diagnosis only when the root cause comes from it", () => {
    const laterStop = { ...diagnosed, failureReason: "The run crashed" };

    expect(diagnosisBehind("Hai quy tắc trái nhau. Cần chọn một.", laterStop, DIAGNOSIS)).toBe(DIAGNOSIS);
    expect(diagnosisBehind("Lượt chạy bị ngắt.", laterStop, DIAGNOSIS)).toBeNull();
    expect(diagnosisBehind("Hai quy tắc trái nhau. Cần chọn một.", undiagnosed, DIAGNOSIS)).toBeNull();
  });

  it("lists the ways on when nobody said what is needed", () => {
    expect(neededFromPerson({ diagnosis: "Needed: nothing", decision: null })).toContain("Chọn một cách");
    expect(neededFromPerson({ diagnosis: null, decision: " " })).toContain("Chọn một cách");
  });
});
