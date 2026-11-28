/**
 * Anonymized 17TRACK API v2.2 fixtures based on live responses from
 * `https://api.17track.net/track/v2.2/{gettrackinfo,register}` (no personal data).
 */

export function deliveredFixture(number: string, deliveredAtIso: string, carrier = 1121) {
  return {
    code: 0,
    data: {
      accepted: [
        {
          number,
          carrier,
          param: null,
          tag: "",
          track_info: {
            shipping_info: {
              shipper_address: {
                country: "AR",
                state: null,
                city: null,
                street: null,
                postal_code: null,
                coordinates: { longitude: null, latitude: null },
              },
              recipient_address: {
                country: "AR",
                state: null,
                city: null,
                street: null,
                postal_code: null,
                coordinates: { longitude: null, latitude: null },
              },
            },
            latest_status: {
              status: "Delivered",
              sub_status: "Delivered_Other",
              sub_status_descr: null,
            },
            latest_event: {
              time_iso: deliveredAtIso,
              time_utc: deliveredAtIso,
              description: "ENTREGADO",
              location: "SUCURSAL DESTINO",
              stage: "Delivered",
            },
            milestone: [
              {
                key_stage: "Delivered",
                time_iso: deliveredAtIso,
                time_utc: deliveredAtIso,
              },
            ],
            tracking: {
              providers_hash: 1,
              providers: [
                {
                  provider: {
                    key: carrier,
                    name: "Correo Argentino",
                    alias: "Correo Argentino",
                    tel: "",
                    homepage: "https://www.correoargentino.com.ar/",
                    country: "AR",
                  },
                  provider_lang: null,
                  service_type: null,
                  latest_sync_status: "Success",
                  latest_sync_time: deliveredAtIso,
                  events_hash: 1,
                  events: [
                    {
                      time_iso: deliveredAtIso,
                      time_utc: deliveredAtIso,
                      description: "ENTREGADO",
                      location: "SUCURSAL DESTINO",
                      stage: "Delivered",
                    },
                  ],
                },
              ],
            },
          },
        },
      ],
      rejected: [],
    },
  };
}

export function inTransitFixture(number: string, carrier = 100497) {
  return {
    code: 0,
    data: {
      accepted: [
        {
          number,
          carrier,
          param: null,
          tag: "",
          track_info: {
            latest_status: {
              status: "InTransit",
              sub_status: "InTransit_PickedUp",
              sub_status_descr: null,
            },
            latest_event: {
              time_iso: "2026-11-26T12:00:00Z",
              time_utc: "2026-11-26T12:00:00Z",
              description: "EN CAMINO",
              location: "PLANTA LOGISTICA",
              stage: "InTransit",
            },
            milestone: [],
            tracking: {
              providers_hash: 1,
              providers: [
                {
                  provider: {
                    key: carrier,
                    name: "Andreani",
                    country: "AR",
                  },
                  latest_sync_status: "Success",
                  events: [],
                },
              ],
            },
          },
        },
      ],
      rejected: [],
    },
  };
}

/** Captured from a live 17TRACK v2.2 response for Correo Argentino (carrier 1121). */
export function notFoundFixture(number: string, carrier = 1121) {
  return {
    code: 0,
    data: {
      accepted: [
        {
          number,
          carrier,
          param: null,
          tag: "",
          track_info: {
            latest_status: {
              status: "NotFound",
              sub_status: "NotFound_Other",
              sub_status_descr: null,
            },
            latest_event: null,
            milestone: [],
            tracking: {
              providers_hash: 0,
              providers: [
                {
                  provider: {
                    key: carrier,
                    name: "Correo Argentino",
                    alias: "Correo Argentino",
                    tel: "",
                    homepage: "https://www.correoargentino.com.ar/",
                    country: "AR",
                  },
                  latest_sync_status: "Success",
                  latest_sync_time: "2026-11-28T16:31:06Z",
                  events_hash: 0,
                  events: [],
                },
              ],
            },
          },
        },
      ],
      rejected: [],
    },
  };
}

/** Captured from live `/gettrackinfo` before calling `/register`. */
export function notRegisteredFixture(number: string) {
  return {
    code: 0,
    data: {
      accepted: [],
      rejected: [
        {
          number,
          error: {
            code: -18019902,
            message: `The tracking number '${number}' does not register, please register first.`,
          },
        },
      ],
    },
  };
}

/** Captured from live `/gettrackinfo` immediately after `/register`. */
export function noInfoYetFixture(number: string) {
  return {
    code: 0,
    data: {
      accepted: [],
      rejected: [
        {
          number,
          error: {
            code: -18019909,
            message: "No tracking information at this time.",
          },
        },
      ],
    },
  };
}

/** Captured from live `/register` for Correo Argentino (carrier 1121). */
export function registerAcceptedFixture(number: string, carrier = 1121) {
  return {
    code: 0,
    data: {
      accepted: [{ number, carrier, origin: 2 }],
      rejected: [],
      errors: [],
    },
  };
}
