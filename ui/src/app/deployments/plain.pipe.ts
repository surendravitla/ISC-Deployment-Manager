import { Pipe, PipeTransform } from '@angular/core';
import { plainKeys } from './deployments.utils';

/** Messages and lists of objects in words: "Transform Email Lower" for "TRANSFORM::Email Lower". */
@Pipe({ name: 'plain', standalone: true })
export class PlainPipe implements PipeTransform {
  transform(v: string | readonly string[] | null | undefined): string {
    return plainKeys(Array.isArray(v) ? v.join(', ') : v as string);
  }
}
