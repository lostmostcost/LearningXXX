import type { AppError } from "@learningxxx/contracts";

/** What the student reads when Claude Code is missing, too old or not signed in with a subscription. */
export const MESSAGES = {
  CLI_NOT_INSTALLED: "Claude Code CLI를 찾지 못했습니다. 공식 설치 후 터미널에서 claude로 로그인하세요.",
  CLI_AUTH_REQUIRED: "Claude 로그인이 없거나 만료되었습니다. 터미널에서 claude를 실행해 구독 계정으로 다시 로그인하세요.",
  FORBIDDEN_CREDENTIAL_ENV: "API 키 또는 다른 공급자 설정이 켜져 있어 구독 로그인으로 실행할 수 없습니다. 해당 환경변수를 지우고 앱을 다시 실행하세요.",
  CLI_VERSION_MISMATCH: "설치된 Claude Code CLI의 버전을 읽지 못했습니다. Claude Code를 업데이트한 뒤 다시 확인하세요.",
} as const;

type Detail = NonNullable<AppError["detail"]>;

export function appError(code: AppError["code"], message: string, detail?: Detail): AppError {
  return { code, message, retryable: false, ...(detail ? { detail } : {}) };
}
