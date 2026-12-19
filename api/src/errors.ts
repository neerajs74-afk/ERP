import { ArgumentsHost, Catch, ExceptionFilter, HttpException } from '@nestjs/common';
import { ZodError } from 'zod';

/**
 * Business rules live in the database and raise messages that start with a
 * code such as "ERP-FI-001: ...". They become HTTP 422 with that code, so
 * clients can show the message and test for the code.
 */
@Catch()
export class ErrorFilter implements ExceptionFilter {
  catch(err: any, host: ArgumentsHost) {
    const res = host.switchToHttp().getResponse();
    if (err instanceof HttpException) {
      const body = err.getResponse();
      return res.status(err.getStatus()).json(typeof body === 'string' ? { message: body } : body);
    }
    if (err instanceof ZodError) {
      return res.status(400).json({ code: 'ERP-REQ-001', message: 'Invalid request', issues: err.issues });
    }
    const msg: string = err?.message ?? 'Unexpected error';
    const m = /^(ERP-[A-Z]+-\d{3}): (.*)$/s.exec(msg);
    if (m) return res.status(422).json({ code: m[1], message: m[2], ...(err.rowErrors ? { rows: err.rowErrors } : {}) });
    if (err?.code === '42501' || /row-level security/.test(msg)) {
      return res.status(403).json({ code: 'ERP-SEC-001', message: 'Not permitted' });
    }
    if (err?.code === '23503' || err?.code === '23505' || err?.code === '23514') {
      return res.status(422).json({ code: 'ERP-DB-' + err.code, message: err.detail ?? msg });
    }
    // eslint-disable-next-line no-console
    console.error(err);
    return res.status(500).json({ code: 'ERP-SYS-001', message: 'Unexpected error' });
  }
}
