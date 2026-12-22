const {
  combinationFromLicence,
  presentHubProfile,
  applyProfileVehicleFields,
} = require("./lib/hub-profile");

describe("hub profile sharing", () => {
  it("maps Taxation Hub licence class to a work vehicle", () => {
    expect(combinationFromLicence("lr_mr")).toBe("rigid");
    expect(combinationFromLicence("hr")).toBe("rigid");
    expect(combinationFromLicence("hc", "short_haul")).toBe("semi");
    expect(combinationFromLicence("hc", "long_haul")).toBe("b_double");
    expect(combinationFromLicence("mc")).toBe("b_double");
    expect(combinationFromLicence("mc", "local")).toBe("semi");
  });

  it("uses a saved Profile work vehicle instead of the licence suggestion", () => {
    const hub = presentHubProfile(
      { username: "sam" },
      {
        profile: {
          licenceClass: "hr",
          driverType: "long_haul",
          workCombination: "b_double",
        },
      }
    );
    expect(hub.workCombination).toBe("b_double");
    expect(hub.suggestedCombinationId).toBe("rigid");
  });

  it("presents the Driver Hub identity Taxation Hub reads", () => {
    const hub = presentHubProfile(
      { username: "james.smith", email: "james@fleet.test", displayPlan: "Pro+", isPro: true },
      {
        profile: {
          name: "James Smith",
          employer: "Betts Transport",
          driverType: "long_haul",
          licenceClass: "mc",
          annualSalary: 125000,
          financialYear: "2025-26",
          cars: [{ id: "1" }],
        },
      }
    );
    expect(hub.linked).toBe(true);
    expect(hub.displayName).toBe("James Smith");
    expect(hub.employer).toBe("Betts Transport");
    expect(hub.licenceLabel).toBe("MC");
    expect(hub.suggestedCombinationId).toBe("b_double");
    expect(hub.workCombination).toBe("b_double");
    expect(hub.driverType).toBe("long_haul");
    expect(hub.workCarCount).toBe(1);
    expect(hub.apps).toEqual(["taxationhub"]);
    expect(hub.fuelVehicles).toBeUndefined();
  });

  it("keeps a saved driver type when the profile is updated", () => {
    const next = applyProfileVehicleFields(
      { driverType: "local", annualSalary: 72000 },
      { driverType: "long_haul", workCombination: "b_double" }
    );
    expect(next.driverType).toBe("local");
  });
});
