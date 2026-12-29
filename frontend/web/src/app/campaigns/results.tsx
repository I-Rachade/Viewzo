import { ReactNode } from "react";
import { CampaignReport, NETWORK_LABELS } from "@/lib/api";
import { share } from "@/lib/campaigns";
import { count, day } from "@/lib/format";
import { countryName } from "../country-select";
import { ViewsChart } from "../views-chart";

type Results = Pick<
  CampaignReport,
  "daily" | "byNetwork" | "byCountry" | "startsAt" | "endsAt" | "verifiedViews"
>;

/** The curve and the split, in the advertiser's report and the shared one. */
export function ResultPanels({
  report,
  children,
}: {
  report: Results;
  // Under the networks.
  children?: ReactNode;
}) {
  return (
    <div className="split">
      <section className="panel">
        <div className="panel-head">
          <h2>Vues vérifiées, cumul</h2>
          <span className="hint">
            Du {day(report.startsAt)} au {day(report.endsAt)}
          </span>
        </div>
        <ViewsChart
          label="Vues vérifiées cumulées, jour par jour"
          points={report.daily.map((d) => ({
            at: new Date(d.date).getTime(),
            views: d.views,
          }))}
          formatX={(t) => day(t)}
        />
      </section>
      <section className="panel">
        <h2>Par réseau</h2>
        {report.byNetwork.length === 0 && (
          <p className="hint">Les vues arrivent après la première vérification.</p>
        )}
        {report.byNetwork.map((n) => (
          <div key={n.network} className="part">
            <strong>{NETWORK_LABELS[n.network]}</strong>
            <span>{count(n.views)} vues</span>
            <div className="progress">
              <span style={{ width: share(n.views, report.verifiedViews) }} />
            </div>
          </div>
        ))}
        {report.byCountry.length > 1 && (
          <p className="hint">
            {report.byCountry
              .map((c) => `${countryName(c.country)} ${count(c.views)}`)
              .join(" · ")}
          </p>
        )}
        {children}
      </section>
    </div>
  );
}
