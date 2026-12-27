import { Ambiente } from '../sri/constants';

/** Ambiente con el que trabaja un emisor cuando no se indica; sin dato, pruebas. */
export const ambienteDe = (emisor: { ambiente?: string | null }): Ambiente =>
  emisor.ambiente === Ambiente.PRODUCCION
    ? Ambiente.PRODUCCION
    : Ambiente.PRUEBAS;
