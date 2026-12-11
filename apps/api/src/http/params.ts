import { HttpError } from './errors';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A route id that isn't a UUID can't name anything the caller owns: 404, like any other miss. */
export function idParam(value: string | string[] | undefined): string {
  if (typeof value !== 'string' || !UUID.test(value)) throw new HttpError(404, 'not_found');
  return value.toLowerCase();
}
