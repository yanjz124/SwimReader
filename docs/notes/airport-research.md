# Airport research (`/airports`)

`AirportResearch.cs` is a `partial` of `AirlineResearch`: the same in-memory window of the per-tail flight log, the
same rules (carrier = callsign prefix, air time = last seen minus actual departure, a ground stop of 5 h or more is
a long stop) and the same LADD handling, with the airport as the subject. Only airline callsigns (three letters and
a digit) count; registration callsigns are counted as `nonAirline` and otherwise left out.

**The server sends movements per (carrier, fleet type) pair**, and each route carries
`by: [[carrier, type, out, in, airMin, timed], ...]`, so the page's AIRLINE and FLEET TYPE filters apply to the
map, the KPIs, the carrier and fleet tables and the bank chart without another request. Each dropdown counts under
the other filter (pick B738 and the airline list shows each airline's B738 flying). The per-day chart and the
new/dropped destinations are all-carrier only.

**Hub size is our reading, not the FAA's list.** The FAA classes airports by share of US passenger enplanements
(large 1%+, medium 0.25-1%, small 0.05-0.25%). We apply those thresholds to each US airport's share of movements by
the catalog's non-cargo carriers only. Counting every airline-style prefix made TEB and HPN medium hubs and VNY, BCT,
APF, OPF and SUA small ones on the live data, because NetJets (EJA), Flexjet (LXJ) and the like file three-letter
callsigns; cargo is out so MEM and SDF aren't large hubs on freight. The cost is that foreign airlines don't count
toward a share. Coverage biases it too: PHNL showed ~17 flights a day and read as a small hub, because the feeds
barely see Hawaii inter-island flying. An airport near a threshold can land one class off. Foreign airports are
`intl`, unresolvable codes `unknown`.

**Banks are in local time**, from `AirportTimeZone`: the airport's state (OurAirports `iso_region`, added to
`AirportDirectory.Airport` as `Region`) with longitude splits for states that straddle a zone line (FL panhandle,
TN, KY, IN, MI's UP, TX El Paso, KS/NE/SD/ND west, ID, OR's Malheur). Approximate near those lines; the busy airports
are well clear. Outside the US the chart is UTC. Arrival hour is last seen (a few minutes late), departure hour is
the actual departure.

Turns and nights here: a tail arriving here whose next leg leaves from here; under 5 h is a turn, longer a night,
credited to the arriving flight's carrier. `AirportResearchTests` pins the counting, the tuples, local hours, turns,
LADD, the hub thresholds and the time zone table.
