/** Helpers that read stream endpoints out of USB configuration descriptors. */

const ADB_DESCRIPTORS = Object.freeze([
  // The usual layout: vendor-specific class, subclass 0x42, protocol 0x01.
  { interfaceClass: 0xff, interfaceSubclass: 0x42, interfaceProtocol: 0x01 },
  // Some devices shorten it to class 0x42, subclass 0x01.
  { interfaceClass: 0x42, interfaceSubclass: 0x01 },
]);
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

/** The interface number of the ADB interface, or null when the device has none. */
export function adbInterfaceNumber(device) {
  for (const { usbInterface, alternate } of alternateSettings(device)) {
    if (isAdbDescriptor(alternate)) return usbInterface.interfaceNumber;
  }
  return null;
}

export function supportsAdb(device) {
  return adbInterfaceNumber(device) !== null;
}

function isAdbDescriptor(alternate) {
  return ADB_DESCRIPTORS.some(
    ({ interfaceClass, interfaceSubclass, interfaceProtocol }) =>
      alternate.interfaceClass === interfaceClass &&
      alternate.interfaceSubclass === interfaceSubclass &&
      (interfaceProtocol === undefined || alternate.interfaceProtocol === interfaceProtocol),
  );
}
