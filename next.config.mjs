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

/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
};

export default nextConfig;
