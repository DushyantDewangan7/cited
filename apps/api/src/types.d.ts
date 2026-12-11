declare global {
  namespace Express {
    interface Request {
      /** Set by requireUser for signed-in requests. */
      user?: { id: string; email: string };
    }
  }
}

export {};
