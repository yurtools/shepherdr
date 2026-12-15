import { foregroundKind } from './remote-session.js';
import { featureOwner } from './spaces.js';

export function specEnabled(settings, space) {
  return (settings?.spaces?.[space]?.planning?.enable_spec ??
    settings?.machines?.local?.planning?.enable_spec ?? settings?.everywhere?.planning?.enable_spec) === true;
}

export function readyForSpec(terminal, feature) {
  return featureOwner(terminal, feature) && Boolean(foregroundKind(terminal)) &&
    ['idle', 'done'].includes(terminal.status?.state) && !terminal.labels?.['herdr.feature.start'] &&
    !terminal.labels?.['herdr.feature.binding'];
}

export function makeSpecMessage(request) {
  if (typeof request !== 'string' || !/^[a-zA-Z0-9-]{8,70}$/.test(request)) throw new Error('Invalid spec request.');
  return `Make a spec from our Feature discussion and start planning once the spec is approved. Use request ID ${request} when creating the spec and reuse that request on retry. This is a request for the spec and plan.`;
}
