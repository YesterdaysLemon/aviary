declare module "gltf-validator" {
  export type ValidationOptions = {
    uri?: string;
    maxIssues?: number;
    externalResourceFunction?: (uri: string) => Promise<Uint8Array>;
  };

  export type ValidationReport = {
    issues?: {
      numErrors?: number;
      numWarnings?: number;
      numInfos?: number;
      truncated?: boolean;
      messages?: unknown[];
    };
  };

  export function validateBytes(
    data: Uint8Array,
    options?: ValidationOptions,
  ): Promise<ValidationReport>;
}
