import type { AuditRunRequest } from '../ui-shell/workerBridge';
import { runReadOnlyAudit } from '../ui-shell/workerBridge';

self.onmessage = (event: MessageEvent<AuditRunRequest>) => {
  const response = runReadOnlyAudit(event.data);
  self.postMessage(response);
};
