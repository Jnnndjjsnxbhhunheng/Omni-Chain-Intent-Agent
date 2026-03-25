export class AppError extends Error {
  public readonly code: string;
  public readonly details?: Record<string, unknown>;

  public constructor(code: string, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = "AppError";
    this.code = code;
    this.details = details;
  }
}

export class ValidationError extends AppError {
  public constructor(message: string, details?: Record<string, unknown>) {
    super("VALIDATION_ERROR", message, details);
    this.name = "ValidationError";
  }
}

export class RiskError extends AppError {
  public constructor(message: string, details?: Record<string, unknown>) {
    super("RISK_ERROR", message, details);
    this.name = "RiskError";
  }
}

export class ExecutionError extends AppError {
  public constructor(message: string, details?: Record<string, unknown>) {
    super("EXECUTION_ERROR", message, details);
    this.name = "ExecutionError";
  }
}

export class NotFoundError extends AppError {
  public constructor(message: string, details?: Record<string, unknown>) {
    super("NOT_FOUND", message, details);
    this.name = "NotFoundError";
  }
}
