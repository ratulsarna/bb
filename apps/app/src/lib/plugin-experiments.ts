import { isExperimentKey } from "@bb/domain/experiments-defaults";
import { useSystemConfig } from "@/hooks/queries/system-queries";

export function useExperiment(key: string): boolean {
  const { data } = useSystemConfig();
  return isExperimentKey(key) && data?.experiments[key] === true;
}
