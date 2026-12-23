import path from "node:path";
import { fileURLToPath } from "node:url";
import { screenNotes } from "./scripts/orch/changes.mjs";

/**
 * 보안 헤더(상황판 2.41.0): 모든 화면·API 응답에 붙임. 다른 사이트가 이 화면을 몰래 틀(iframe)에 넣거나,
 * 파일 형식을 속이거나, 주소를 남의 사이트로 흘리는 것을 막는다. 프로젝트 점검 S3가 모든 Next 프로젝트에서 같은 네 가지를 확인한다.
 * 콘텐츠 보안 정책(CSP)은 화면을 깨뜨릴 수 있어 사람이 정한 뒤 넣는다.
 */
export const securityHeaders = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "X-Frame-Options", value: "SAMEORIGIN" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
];

/** 패치노트(2.196.0): 변경 기록 docs/changes/*.json에서 화면에 보일 칸만 빌드 때 넣는다. 깨진 기록이 있으면 빌드가 멈춘다. */
export const changeNotes = () => screenNotes(path.dirname(fileURLToPath(import.meta.url)));

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  env: { CHANGE_NOTES: JSON.stringify(changeNotes()) },
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
};

export default nextConfig;
