import { getNativeShell } from "@/lib/native-shell";
import { sdk } from "@/lib/sdk";

function parseAdoptedDevice(result: unknown): boolean {
  if (typeof result !== "object" || result === null || Array.isArray(result)) {
    throw new Error("Invalid adopt-device response");
  }
  const adopted = Reflect.get(result, "adopted");
  if (typeof adopted !== "boolean") {
    throw new Error("Invalid adopt-device response");
  }
  return adopted;
}

let adoption: Promise<boolean> | null = null;

async function adoptNativeShellDevice(): Promise<boolean> {
  const shell = getNativeShell();
  if (shell?.handshake.deviceAccess !== "adopt") return false;
  const pairing = await sdk.experimental_access.createPairing();
  const result = await shell.request("adopt-device", { code: pairing.code });
  return parseAdoptedDevice(result);
}

export function adoptNativeShellDeviceOnce(): Promise<boolean> {
  adoption ??= adoptNativeShellDevice().catch((error: unknown) => {
    console.warn(
      "Could not sign the bb mobile app in with its device key",
      error,
    );
    return false;
  });
  return adoption;
}

export function resetNativeDeviceAdoptionForTests(): void {
  adoption = null;
}
