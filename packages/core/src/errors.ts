/** An error the API maps to `status` (e.g. 400 for bad input, 409 for a conflict). Core and the server share it. */
export class CoreError extends Error {
  constructor(public status: number, message: string) {
    super(message);
    this.name = 'CoreError';
  }
}
