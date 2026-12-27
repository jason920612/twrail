intent Progress<i64>(elapsed:0..90000, duration:1..90000) -> 0..900000000 {
    uses [];
    ensures result == (elapsed>=duration ? 10000 : elapsed*10000/duration);
}
fn progress implements Progress {
    return [elapsed, duration] = elapsed>=duration ? 10000 : elapsed*10000/duration;
}

intent Motion<i64>(t:0..10000) -> -100000..100000 {
    uses [];
    ensures result == (t<1500 ? t*t/2550 : t>8500 ? 10000-(10000-t)*(10000-t)/2550 : (t-750)*10000/8500);
}
fn motion implements Motion {
    return [t] = t<1500 ? t*t/2550 : t>8500 ? 10000-(10000-t)*(10000-t)/2550 : (t-750)*10000/8500;
}

intent Learn<i64>(estimate:0..14400, observed:0..14400, weight:1..32) -> 0..500000 {
    uses [];
    ensures result == ((estimate*weight+observed+weight/2)/(weight+1));
}
fn learn implements Learn {
    return [estimate, observed, weight] = (estimate*weight+observed+weight/2)/(weight+1);
}

intent Forecast<i64>(base:1..14400, typical:0..14400, samples:0..100, held:0..14400) -> 0..1500000 {
    uses [];
    ensures result == ((base*3+typical*samples)/(3+samples)+held);
}
fn forecast implements Forecast {
    return [base, typical, samples, held] = (base*3+typical*samples)/(3+samples)+held;
}

intent Braking<i64>(speed:0..1400, decel:1..50) -> 0..98000 {
    uses [];
    ensures result == (speed*speed/(20*decel));
}
fn braking implements Braking {
    return [speed, decel] = speed*speed/(20*decel);
}

intent Drive<i64>(speed:0..1400, power:0..50, brake:0..50, limit:1..1400) -> 0..1400 {
    uses [];
    ensures result == (speed+power<=brake ? 0 : speed+power-brake>limit ? limit : speed+power-brake);
}
fn drive implements Drive {
    return [speed, power, brake, limit] = speed+power<=brake ? 0 : speed+power-brake>limit ? limit : speed+power-brake;
}

intent Transfer<i64>(slack:0..86400, walk:0..3600, uncertainty:1..3600) -> 0..8640000 {
    uses [];
    ensures result == (slack<walk ? 0 : slack>=walk+uncertainty ? 100 : (slack-walk)*100/uncertainty);
}
fn transfer implements Transfer {
    return [slack, walk, uncertainty] = slack<walk ? 0 : slack>=walk+uncertainty ? 100 : (slack-walk)*100/uncertainty;
}

intent Demand<i64>(people:0..50000, fare:0..5000, wait:0..86400, crowd:0..100) -> 0..50000 {
    uses [];
    ensures result == (people*10000/(10000+fare*fare*2+wait*10+crowd*40));
}
fn demand implements Demand {
    return [people, fare, wait, crowd] = people*10000/(10000+fare*fare*2+wait*10+crowd*40);
}

intent Dispatch<i64>(late:0..86400, people:0..20000, wait:0..86400, goal:0..4) -> 0..1728000000 {
    uses [];
    ensures result == (goal==0 ? late : goal==1 ? 1 : goal==2 ? people*wait : goal==3 ? people*late : 86400-wait);
}
fn dispatch implements Dispatch {
    return [late, people, wait, goal] = goal==0 ? late : goal==1 ? 1 : goal==2 ? people*wait : goal==3 ? people*late : 86400-wait;
}

intent Cost<i64>(cars:1..30, meters:0..5000000, wear:0..100) -> 0..300000 {
    uses [];
    ensures result == (cars*meters*(100+wear)/100000);
}
fn cost implements Cost {
    return [cars, meters, wear] = cars*meters*(100+wear)/100000;
}

intent Headway<i64>(arrival:0..500000, clear:0..500000, gap:0..3600) -> 0..503600 {
    uses [];
    ensures result == (arrival>clear+gap ? arrival : clear+gap);
}
fn headway implements Headway {
    return [arrival, clear, gap] = arrival>clear+gap ? arrival : clear+gap;
}

intent Error<i64>(actual:0..86400, predicted:0..86400) -> 0..86400 {
    uses [];
    ensures result == (actual>=predicted ? actual-predicted : predicted-actual);
}
fn error implements Error {
    return [actual, predicted] = actual>=predicted ? actual-predicted : predicted-actual;
}

intent Drift<i64>(miss:0..100000, samples:0..100000, prior:0..10000) -> 0..50010000 {
    uses [];
    requires miss <= samples;
    ensures result == (miss*10000+20*prior)/(samples+20);
}
fn drift implements Drift {
    return [miss, samples, prior] = (miss*10000+20*prior)/(samples+20);
}

// Compare millisecond timestamps without rounding a miss down to 15 seconds.
intent OnTarget<i64>(errorMs:0..86400000) -> 0..1 {
    uses [];
    ensures result == (errorMs<=15000 ? 1 : 0);
}
fn onTarget implements OnTarget {
    return [errorMs] = errorMs<=15000 ? 1 : 0;
}

// Learn signed persistent timing bias. Dampen sparse samples, cap influence
// on future predictions, and leave the original errors intact for evaluation.
intent Bias<i64>(offset:-180..180, residual:-86400..86400) -> -180..180 {
    uses [];
    ensures result == (offset*4+residual>900 ? 180 : offset*4+residual< -900 ? -180 : (offset*4+residual)/5);
}
fn bias implements Bias {
    return [offset, residual] = offset*4+residual>900 ? 180 : offset*4+residual< -900 ? -180 : (offset*4+residual)/5;
}

// One minute index may come from truncation or nearest-minute rounding.
// Relative likelihood for a candidate true second, in integer weights.
intent MinuteWeight<i64>(delta:-60..60, truncateWeight:0..1000) -> 0..2000 {
    uses [];
    ensures result == ((delta>=0 && delta<60 ? truncateWeight : 0) +
        (delta>= -30 && delta<30 ? 1000-truncateWeight : 0));
}
fn minuteWeight implements MinuteWeight {
    return [delta, truncateWeight] = (delta>=0 && delta<60 ? truncateWeight : 0) +
        (delta>= -30 && delta<30 ? 1000-truncateWeight : 0);
}

// Available runtime does not imply that all of it can be recovered.
intent Recovery<i64>(late:0..86400, scheduled:0..86400, usual:0..86400, dwell:0..86400) -> 0..86400 {
    uses [];
    ensures result == (late < ((scheduled>usual ? scheduled-usual : 0) + (dwell>30 ? dwell-30 : 0))/3 ?
        late : ((scheduled>usual ? scheduled-usual : 0) + (dwell>30 ? dwell-30 : 0))/3);
}
fn recovery implements Recovery {
    let slack [scheduled, usual, dwell] = ((scheduled>usual ? scheduled-usual : 0) + (dwell>30 ? dwell-30 : 0))/3;
    return [late, slack] = late < slack ? late : slack;
}
// Symmetric acceleration, cruise, braking. Units are parts per million.
intent Cruise<i64>(t:0..1000000,ramp:10000..400000) -> -100000000..100000000 {
    uses [];
    ensures result == (t<ramp ? t*t*500000/(ramp*(1000000-ramp)) :
       t>1000000-ramp ? 1000000-(1000000-t)*(1000000-t)*500000/(ramp*(1000000-ramp)) :
       (2*t-ramp)*500000/(1000000-ramp));
}
fn cruise implements Cruise {
    return [t,ramp] = t<ramp ? t*t*500000/(ramp*(1000000-ramp)) :
       t>1000000-ramp ? 1000000-(1000000-t)*(1000000-t)*500000/(ramp*(1000000-ramp)) :
       (2*t-ramp)*500000/(1000000-ramp);
}
// Minute-only study. Express durations in milliseconds to keep pooled averages
// precise. Three physical and two pooled pseudo-observations stabilize cold starts.
intent SectionPrior<i64>(physical:0..3600000,pool:0..3600000,total:0..180000000,count:0..50) -> 0..40000000 {
    uses [];
    ensures result == (3*physical+2*pool+total)/(5+count);
}
fn sectionPrior implements SectionPrior {
    return [physical,pool,total,count] = (3*physical+2*pool+total)/(5+count);
}
// A disruption may persist past the latest report. Dampen the measured
// delay growth rate and stop extrapolating after ten scheduled minutes.
intent Growth<i64>(change:0..14400,elapsed:1..5400,horizon:0..600) -> 0..300 {
    uses [];
    ensures result == (change*horizon/(elapsed*2)>300 ? 300 : change*horizon/(elapsed*2));
}
fn growth implements Growth {
    let extra [change,elapsed,horizon] = change*horizon/(elapsed*2);
    return [extra] = extra>300 ? 300 : extra;
}

// Synthetic passengers per minute, with 1/30 of those waiting leaving
// the queue each minute. Through stations and hubs generate more demand.
intent Queue<i64>(waiting:0..6000, branches:1..12, peak:0..1) -> 0..6000 {
    uses [];
    ensures result == (waiting*29/30+(8+branches*4)*(peak==1 ? 3 : 1));
}
fn queue implements Queue {
    return [waiting,branches,peak] = waiting*29/30+(8+branches*4)*(peak==1 ? 3 : 1);
}

// Estimate a run's operating contribution per simulated minute. Penalize
// occupancy of the track by services that have been slow to clear it.
intent YieldRate<i64>(tickets:0..3600, fare:0..5000, expense:0..10000000, seconds:1..500000, lost:0..86400) -> -600000000..1080000000 {
    uses [];
    ensures result == ((tickets*fare-expense)*60/(seconds+lost));
}
fn yieldRate implements YieldRate {
    return [tickets,fare,expense,seconds,lost] = (tickets*fare-expense)*60/(seconds+lost);
}

// Adjust the next departure interval from realized demand and operating losses.
intent Frequency<i64>(occupancy:0..100, loss:0..1) -> 180..1200 {
    uses [];
    ensures result == (900-occupancy*7+loss*300);
}
fn frequency implements Frequency {
    return [occupancy,loss] = 900-occupancy*7+loss*300;
}
// Minimum running time for the symmetric 15% acceleration profile.
// 'maximum' is a simulated speed cap in tenths of metres per second.
intent RunFloor<i64>(metres:1..100000, maximum:1..1400) -> 0..2000000 {
    uses [];
    ensures result == ((metres*200+maximum*17-1)/(maximum*17));
}
fn runFloor implements RunFloor {
    return [metres,maximum] = (metres*200+maximum*17-1)/(maximum*17);
}

// Discount old evidence. Both arguments are probability masses in ppm.
intent LagMass<i64>(old:0..1000000, sample:0..1000000) -> 0..1000000 {
    uses [];
    ensures result == ((old*99+sample+50)/100);
}
fn lagMass implements LagMass {
    return [old,sample] = (old*99+sample+50)/100;
}

// Signed seconds left after walking, late arrival and early departure.
intent ConnectionMargin<i64>(gap:-86400..86400, walk:0..3600, late:0..3600, early:0..3600) -> -97200..86400 {
    uses [];
    ensures result == (gap-walk-late-early);
}
fn connectionMargin implements ConnectionMargin {
    return [gap,walk,late,early] = gap-walk-late-early;
}

// Minimum absolute error compatible with two consecutive position reports.
intent WindowLoss<i64>(estimate:0..86400000, left:0..86400000, right:0..86400000) -> 0..86400000 {
    uses [];
    ensures result == (estimate<left ? left-estimate : estimate>right ? estimate-right : 0);
}
fn windowLoss implements WindowLoss {
    return [estimate,left,right] = estimate<left ? left-estimate : estimate>right ? estimate-right : 0;
}

// Attribute a fraction of the observed delay increase to a shared directed
// track segment. Half strength, at most five minutes per prediction.
intent SharedDelay<i64>(increase:0..14400, overlap:0..1000000, distance:1..1000000) -> 0..300 {
    uses [];
    requires overlap <= distance;
    ensures result == (increase*overlap/(distance*2)>300 ? 300 : increase*overlap/(distance*2));
}
fn sharedDelay implements SharedDelay {
    let share [increase,overlap,distance] = increase*overlap/(distance*2);
    return [share] = share>300 ? 300 : share;
}

// Shrink a directed section's correction toward four pooled observations.
// Shift to non-negative seconds before division so ties round toward +infinity.
intent SectionShift<i64>(pooled:-120..120, section:-120..120, samples:0..1000000) -> -120..120 {
    uses [];
    ensures result == (((pooled+120)*8+(section+120)*samples*2+samples+4)/(samples*2+8)>240 ? 120 : ((pooled+120)*8+(section+120)*samples*2+samples+4)/(samples*2+8)-120);
}
fn sectionShift implements SectionShift {
    let shift [pooled,section,samples] = ((pooled+120)*8+(section+120)*samples*2+samples+4)/(samples*2+8);
    return [shift] = shift>240 ? 120 : shift-120;
}

// Approximate the span of one side of a split polling window.
// Only counts are visible. A nonempty group occupies at least one second.
intent BatchSpan<i64>(count:1..100000, total:1..100000, cadence:1..60) -> 1..60 {
    uses [];
    requires count <= total;
    ensures result == ((count*cadence*2+total)/(total*2)<1 ? 1 : ((count*cadence*2+total)/(total*2)>60 ? 60 : (count*cadence*2+total)/(total*2)));
}
fn batchSpan implements BatchSpan {
    let span [count,cadence,total] = (count*cadence*2+total)/(total*2);
    return [span] = span<1 ? 1 : (span>60 ? 60 : span);
}

// Trade interval width against the minimum gap to a minute observation.
// A one-second miss costs ten seconds of width (nominal 80% interval).
intent RangeScore<i64>(width:0..1000000, gap:0..1000000) -> 0..11000000 {
    uses [];
    ensures result == width+10*gap;
}
fn rangeScore implements RangeScore {
    return [width,gap] = width+10*gap;
}

// Minimum distance from a predicted delay to a reported minute interval.
// left/right allow separate evaluation of rounding and truncation.
intent MinuteLoss<i64>(delta:-20000..20000, left:0..60, right:0..60) -> 0..20000 {
    uses [];
    ensures result == (delta < -left ? -left-delta : (delta>right ? delta-right : 0));
}
fn minuteLoss implements MinuteLoss {
    return [delta,left,right] = delta < -left ? -left-delta : (delta>right ? delta-right : 0);
}

// Prior weight in ppm. A uniform batch of width w has variance w*w/12.
// prior is the incoming variance in hundredths of a second squared.
intent BatchGain<i64>(width:1..60, prior:1..100000) -> 0..1000000 {
    uses [];
    ensures result == (width*width*100000000/(width*width*100+12*prior)>1000000 ? 1000000 : width*width*100000000/(width*width*100+12*prior));
}
fn batchGain implements BatchGain {
    let weight [width,prior] = width*width*100000000/(width*width*100+12*prior);
    return [weight] = weight>1000000 ? 1000000 : weight;
}

// Twice the residual from the sample median, bounded to +/-15 seconds.
// Doubled units preserve half seconds for even sample counts.
intent BoundedResidual<i64>(offset:-90..90, median2:-180..180) -> -30..30 {
    uses [];
    ensures result == (offset*2-median2 < -30 ? -30 : (offset*2-median2 > 30 ? 30 : offset*2-median2));
}
fn boundedResidual implements BoundedResidual {
    let delta [offset,median2] = offset*2-median2;
    return [delta] = delta < -30 ? -30 : (delta > 30 ? 30 : delta);
}

// Short-history weight in per mille. Shrink the recent net improvement
// by twenty neutral observations. One second saved earns full weight.
intent RecentWeight<i64>(saved:0..120000, samples:0..60) -> 0..1000 {
    uses [];
    ensures result == (saved*1000/(samples+20)>1000 ? 1000 : saved*1000/(samples+20));
}
fn recentWeight implements RecentWeight {
    let gain [saved,samples] = saved*1000/(samples+20);
    return [gain] = gain > 1000 ? 1000 : gain;
}

// Most recent 31 same-direction station intervals. Larger corrections
// require more evidence. Return 1 only when the historical spread permits it.
intent StationEvidence<i64>(samples:0..31, spread:0..1800000, change:0..1800) -> 0..1 {
    uses [];
    ensures result == (samples<3 ? 0 : (change>600 ? 0 : (samples<5 ? (change>240 ? 0 : (spread>20000 ? 0 : 1)) : (spread>60000 ? 0 : 1))));
}
fn stationEvidence implements StationEvidence {
    return [samples,spread,change] = samples<3 ? 0 : (change>600 ? 0 : (samples<5 ? (change>240 ? 0 : (spread>20000 ? 0 : 1)) : (spread>60000 ? 0 : 1)));
}

// The position report supplies a lower bound on the motion phase.
// Traverse the remaining phase by the original forecast arrival.
intent RemainingPhase<i64>(start:0..10000, fraction:0..10000) -> 0..10000 {
    uses [];
    ensures result == 10000-(10000-start)*(10000-fraction)/10000;
}
fn remainingPhase implements RemainingPhase {
    return [start,fraction] = 10000-(10000-start)*(10000-fraction)/10000;
}

// Every nonnegative delay minute has a latest compatible delay of at
// least 30 s under rounding, and at least 60 s under truncation.
// Within the first half minute, shift only up to the smaller bound.
intent BoundedOffset<i64>(predicted:-20000..20000, step:0..30) -> 0..30 {
    uses [];
    ensures result == (predicted>=30 ? 0 : (predicted+step>30 ? 30-predicted : step));
}
fn boundedOffset implements BoundedOffset {
    return [predicted,step] = predicted>=30 ? 0 : (predicted+step>30 ? 30-predicted : step);
}

// Equal weight for the two central residuals of one directed section.
// Round the running time to a second and preserve the physical minimum.
intent SectionMedian<i64>(base:60..5000, lower:-120..120, upper:-120..120, minimum:1..5000) -> 1..5120 {
    uses [];
    ensures result == ((base*2+lower+upper+1)/2 < minimum ? minimum : (base*2+lower+upper+1)/2);
}
fn sectionMedian implements SectionMedian {
    let duration [base,lower,upper] = (base*2+lower+upper+1)/2;
    return [duration,minimum] = duration<minimum ? minimum : duration;
}

// A new source observation still places the train in the section.
// Round the sample median in milliseconds and bound the remaining time.
intent ApproachRemaining<i64>(lower:1..1800000, upper:1..1800000) -> 2..60 {
    uses [];
    ensures result == ((lower+upper+1000)/2000<2 ? 2 : ((lower+upper+1000)/2000>60 ? 60 : (lower+upper+1000)/2000));
}
fn approachRemaining implements ApproachRemaining {
    let seconds [lower,upper] = (lower+upper+1000)/2000;
    return [seconds] = seconds<2 ? 2 : (seconds>60 ? 60 : seconds);
}

// Extend only to the lower median of prior passage windows, never past
// the earliest upper bound in that set. Cap one adjustment at two minutes.
intent PassageExtension<i64>(baseline:0..3600000, lower:0..3600000, upper:0..3600000) -> 0..120000 {
    uses [];
    ensures result == (lower<=baseline ? 0 : (upper<=baseline ? 0 : ((lower<upper ? lower : upper)-baseline>120000 ? 120000 : (lower<upper ? lower : upper)-baseline)));
}
fn passageExtension implements PassageExtension {
    let edge [lower,upper] = lower<upper ? lower : upper;
    return [edge,baseline] = edge<=baseline ? 0 : (edge-baseline>120000 ? 120000 : edge-baseline);
}

// Shrink each history group's residual toward zero with 20 neutral samples.
intent DriftResidual<i64>(residual:-1000000000..1000000000, samples:0..100000) -> -2500..2500 {
    uses [];
    ensures result == (residual/(samples+20)<-2500 ? -2500 : (residual/(samples+20)>2500 ? 2500 : residual/(samples+20)));
}
fn driftResidual implements DriftResidual {
    let correction [residual,samples] = residual/(samples+20);
    return [correction] = correction<-2500 ? -2500 : (correction>2500 ? 2500 : correction);
}

// Demonstration timetable only. Mean running speeds are 18 and 55 m/s,
// with acceleration and braking allowances. Station dwell is separate.
intent AtlasRun<i64>(metres:1..300000, fast:0..1) -> 20..17000 {
    uses [];
    ensures result == (fast==1 ? 75+(metres+54)/55 : 25+(metres+17)/18);
}
fn atlasRun implements AtlasRun {
    return [metres,fast] = fast==1 ? 75+(metres+54)/55 : 25+(metres+17)/18;
}

// Aerial follow camera. Heading changes are in tenths of a degree.
// Ease toward the shortest signed arc and limit rotation to 36 degrees/s.
intent ScenicPan<i64>(delta:-1800..1800, ms:1..250) -> -90..90 {
    uses [];
    ensures result == (delta*ms/400 > (36*ms+99)/100 ? (36*ms+99)/100 : (delta*ms/400 < 0-(36*ms+99)/100 ? 0-(36*ms+99)/100 : delta*ms/400));
}
fn scenicPan implements ScenicPan {
    let step [delta,ms] = delta*ms/400;
    let limit [ms] = (36*ms+99)/100;
    return [step,limit] = step>limit ? limit : (step<0-limit ? 0-limit : step);
}

// Speed in decimetres per second, camera zoom in hundredths of a level.
intent ScenicZoom<i64>(speed:0..1200, cars:1..20) -> 1500..1750 {
    uses [];
    ensures result == 1730-speed/10-cars*4;
}
fn scenicZoom implements ScenicZoom {
    return [speed,cars] = 1730-speed/10-cars*4;
}

// Real car pitch in millimetres. Keep the centre of each body on the
// rail spline, including the longer driving cars at both ends.
intent ConsistOffset<i64>(index:0..19, cab:9000..30000, coach:9000..30000) -> 0..600000 {
    uses [];
    ensures result == (index==0 ? 0 : cab+(index-1)*coach);
}
fn consistOffset implements ConsistOffset {
    return [index,cab,coach] = index==0 ? 0 : cab+(index-1)*coach;
}

// Tangent setback in millimetres. Adjacent rounded corners together
// occupy at most 90% of a straight, even on densely sampled curves.
intent RailSetback<i64>(shorter:0..100000000, requested:0..300000) -> 0..300000 {
    uses [];
    ensures result == (shorter*45/100<requested ? shorter*45/100 : requested);
}
fn railSetback implements RailSetback {
    let cap [shorter] = shorter*45/100;
    return [cap,requested] = cap<requested ? cap : requested;
}

// Sandbox crossover. A cubic smoothstep joins parallel track centres
// 6.4 metres apart with zero lateral slope at both ends. Output in mm.
intent TurnoutShift<i64>(phase:0..1000) -> 0..6400 {
    uses [];
    ensures result == (phase*phase*(3000-2*phase)*64/10000000>6400 ? 6400 : phase*phase*(3000-2*phase)*64/10000000);
}
fn turnoutShift implements TurnoutShift {
    let offset [phase] = phase*phase*(3000-2*phase)*64/10000000;
    return [offset] = offset>6400 ? 6400 : offset;
}

// Connected rail paths only. Preserve a matched timetable platform before
// ranking the remaining options by geometry, direction and service.
intent TrackCost<i64>(weight:0..999, missed:0..2, service:0..2) -> 0..21099 {
    uses [];
    ensures result == weight+missed*10000+service*50;
}
fn trackCost implements TrackCost {
    return [weight,missed,service] = weight+missed*10000+service*50;
}
