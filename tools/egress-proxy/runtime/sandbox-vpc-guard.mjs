export const APPROVED_SANDBOX_EGRESS_VPC = Object.freeze({
  serviceId: "01a21ff7-dc23-7963-9bf3-5cb26dbb13c0",
  name: "bor-ai-railway-egress-staging",
  type: "http",
  httpPort: 10001,
  httpsPort: null,
  hostIpv4: "127.0.0.1",
  tunnelId: "4c9c38ff-e765-4aeb-bc75-c2e3a02aaa9f"
});

export function isApprovedSandboxServiceId(value) {
  return typeof value === "string" &&
    value.toLowerCase() === APPROVED_SANDBOX_EGRESS_VPC.serviceId;
}

export function matchesApprovedSandboxService(service) {
  const expected = APPROVED_SANDBOX_EGRESS_VPC;
  return Boolean(service &&
    service.service_id === expected.serviceId &&
    service.name === expected.name &&
    service.type === expected.type &&
    service.http_port === expected.httpPort &&
    service.https_port === expected.httpsPort &&
    service.host?.ipv4 === expected.hostIpv4 &&
    service.host?.network?.tunnel_id === expected.tunnelId);
}
