/** Helpers that read stream endpoints out of USB configuration descriptors. */

export const INTERFACE_CLASS_ADB = 0x42;
export const ADB_SUBCLASS = 0x01;
export const ENDPOINT_TYPE_BULK = "bulk";

function* alternateSettings(device) {
  for (const configuration of device.configurations) {
    for (const usbInterface of configuration.interfaces) {
      for (const alternate of usbInterface.alternates) {
        yield { configuration, usbInterface, alternate };
      }
    }
  }
}

export function bulkEndpoints(alternate) {
  const endpoints = { in: null, out: null };
  for (const endpoint of alternate.endpoints ?? []) {
    if (endpoint.type !== ENDPOINT_TYPE_BULK) continue;
    if (endpoint.direction === "in") endpoints.in = endpoint.endpointNumber;
    if (endpoint.direction === "out") endpoints.out = endpoint.endpointNumber;
  }
  return endpoints;
}

/**
 * Locates a bulk IN/OUT pair. A preferred interface number wins when it has
 * such a pair; otherwise the first interface that qualifies is returned.
 */
export function findStreamInterface(device, preferredInterface = null) {
  let firstAvailable = null;
  for (const { configuration, usbInterface, alternate } of alternateSettings(device)) {
    const endpoints = bulkEndpoints(alternate);
    if (endpoints.in === null || endpoints.out === null) continue;
    const stream = {
      configurationValue: configuration.configurationValue,
      interfaceNumber: usbInterface.interfaceNumber,
      alternateSetting: alternate.alternateSetting,
      endpointIn: endpoints.in,
      endpointOut: endpoints.out,
    };
    if (usbInterface.interfaceNumber === preferredInterface) return stream;
    firstAvailable ??= stream;
  }
  return firstAvailable;
}

export function supportsAdb(device) {
  for (const { alternate } of alternateSettings(device)) {
    if (alternate.interfaceClass === INTERFACE_CLASS_ADB && alternate.interfaceSubclass === ADB_SUBCLASS) return true;
  }
  return false;
}
