export type ProbeStep = "fetch-branch" | "make-worktree" | "merge-base";

export interface ProbeStepFacts {
  step: ProbeStep;
  branch: string;
}

const NOTHING_RAN = "Agent Fleet chưa chạy thử được lệnh nghiệm thu nào, vì";
const SEE_DETAIL = "xem lỗi ở phần Technical details của task";
const UNKNOWN_CAUSE = `${NOTHING_RAN} gặp lỗi khi chuẩn bị chạy. Bạn cần ${SEE_DETAIL}, sửa rồi bấm Resume.`;

const STEP_TEXTS: Record<ProbeStep, (branch: string) => string> = {
  "fetch-branch": (branch) => `không lấy được nhánh ${branch} từ GitHub. Bạn cần kiểm tra mạng, quyền truy cập repository và nhánh đó còn hay không, rồi bấm Resume.`,
  "make-worktree": () => `không tạo được worktree để chạy, hoặc lệnh cài đặt của repository bị lỗi. Bạn cần ${SEE_DETAIL}, sửa rồi bấm Resume.`,
  "merge-base": (branch) => `không gộp được nhánh ${branch} vào nhánh của pull request. Bạn cần ${SEE_DETAIL}, sửa rồi bấm Resume; hoặc tự gộp ${branch} vào nhánh đó rồi push.`,
};

export const COMMAND_CANNOT_RUN_TEXT = "Lệnh nghiệm thu của task không chạy được trên máy này. Bạn cần xem lệnh và lỗi ở phần Technical details của task, sửa môi trường hoặc quyền của developer, rồi bấm Resume.";

export class ProbeStepError extends Error {
  override name = "ProbeStepError";
  readonly facts: ProbeStepFacts;

  constructor(facts: ProbeStepFacts, cause: unknown) {
    super(cause instanceof Error ? cause.message : String(cause), { cause });
    this.facts = facts;
  }
}

export async function runProbeStep<T>(facts: ProbeStepFacts, work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    throw new ProbeStepError(facts, error);
  }
}

export function probeFailureTextOf(error: unknown): string {
  if (!(error instanceof ProbeStepError)) return UNKNOWN_CAUSE;
  return `${NOTHING_RAN} ${STEP_TEXTS[error.facts.step](error.facts.branch)}`;
}

export function servicesNotReadyText(repository: string): string {
  return `Dịch vụ mà ${repository} cần chưa sẵn sàng, nên task chưa được chạy. Bạn cần ${SEE_DETAIL}, bật dịch vụ đó rồi bấm Resume.`;
}
