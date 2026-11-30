package org.mage.test.cards.single.trk;

import mage.abilities.keyword.HasteAbility;
import mage.abilities.keyword.TrampleAbility;
import mage.constants.PhaseStep;
import mage.constants.Zone;
import mage.counters.CounterType;
import org.junit.Test;
import org.mage.test.player.TestPlayer;
import org.mage.test.serverside.base.CardTestPlayerBase;

/**
 * Creatures among the Pioneer cards completed on 30 November 2026.
 *
 * @author Thoughtseize
 */
public class PioneerCreaturesTest extends CardTestPlayerBase {

    @Test
    public void test_HoloEngineer_ReplacesEveryToken() {
        addCard(Zone.HAND, playerA, "Holo-Engineer"); // {2}{G}{G}
        addCard(Zone.HAND, playerA, "Raise the Alarm"); // {1}{W}: two 1/1 Soldiers
        addCard(Zone.BATTLEFIELD, playerA, "Forest", 4);
        addCard(Zone.BATTLEFIELD, playerA, "Plains", 2);

        castSpell(1, PhaseStep.PRECOMBAT_MAIN, playerA, "Holo-Engineer");
        waitStackResolved(1, PhaseStep.PRECOMBAT_MAIN);
        castSpell(1, PhaseStep.POSTCOMBAT_MAIN, playerA, "Raise the Alarm");

        setStrictChooseMode(true);
        setStopAt(1, PhaseStep.END_TURN);
        execute();

        assertPermanentCount(playerA, "Illusion Token", 3);
        assertPermanentCount(playerA, "Soldier Token", 0);
    }

    @Test
    public void test_TemporalConqueror_ReturnsLand() {
        skipInitShuffling();
        addCard(Zone.LIBRARY, playerA, "Grizzly Bears", 2);
        addCard(Zone.LIBRARY, playerA, "Mountain");
        addCard(Zone.HAND, playerA, "Temporal Conqueror");
        addCard(Zone.BATTLEFIELD, playerA, "Forest", 3);

        castSpell(1, PhaseStep.PRECOMBAT_MAIN, playerA, "Temporal Conqueror");
        setChoice(playerA, "Mountain");

        setStrictChooseMode(true);
        setStopAt(1, PhaseStep.END_TURN);
        execute();

        assertHandCount(playerA, "Mountain", 1);
        assertGraveyardCount(playerA, "Grizzly Bears", 2);
        assertPermanentCount(playerA, "Treasure Token", 0);
    }

    @Test
    public void test_TemporalConqueror_TreasureWithoutLand() {
        skipInitShuffling();
        addCard(Zone.LIBRARY, playerA, "Grizzly Bears", 3);
        addCard(Zone.HAND, playerA, "Temporal Conqueror");
        addCard(Zone.BATTLEFIELD, playerA, "Forest", 3);

        castSpell(1, PhaseStep.PRECOMBAT_MAIN, playerA, "Temporal Conqueror");

        setStrictChooseMode(true);
        setStopAt(1, PhaseStep.END_TURN);
        execute();

        assertPermanentCount(playerA, "Treasure Token", 1);
    }

    @Test
    public void test_Gowron_SacrificeKlingon() {
        addCard(Zone.BATTLEFIELD, playerA, "Gowron, Eager for Battle");
        addCard(Zone.BATTLEFIELD, playerA, "Targ Wrangler"); // Klingon

        activateAbility(1, PhaseStep.PRECOMBAT_MAIN, playerA, "Sacrifice another creature");
        setChoice(playerA, "Targ Wrangler");

        setStrictChooseMode(true);
        setStopAt(1, PhaseStep.END_TURN);
        execute();

        assertGraveyardCount(playerA, "Targ Wrangler", 1);
        assertCounterCount(playerA, "Gowron, Eager for Battle", CounterType.P1P1, 1);
        assertAbility(playerA, "Gowron, Eager for Battle", TrampleAbility.getInstance(), true);
        assertHandCount(playerA, 1);
        assertLife(playerA, 19);
    }

    @Test
    public void test_KaiWinn_ChosenNameCostsThreeLife() {
        addCard(Zone.HAND, playerA, "Kai Winn, Faithless Leader");
        addCard(Zone.BATTLEFIELD, playerA, "Swamp", 2);
        addCard(Zone.HAND, playerB, "Lightning Bolt");
        addCard(Zone.BATTLEFIELD, playerB, "Mountain");

        castSpell(1, PhaseStep.PRECOMBAT_MAIN, playerA, "Kai Winn, Faithless Leader");
        setChoice(playerA, "Lightning Bolt");
        castSpell(2, PhaseStep.PRECOMBAT_MAIN, playerB, "Lightning Bolt", playerA);

        setStrictChooseMode(true);
        setStopAt(2, PhaseStep.END_TURN);
        execute();

        assertLife(playerB, 20 - 3);
        assertLife(playerA, 20 - 3);
    }

    @Test
    public void test_TashaYar_TokenFromGraveyard() {
        addCard(Zone.GRAVEYARD, playerA, "Tasha Yar, Out of Time");
        addCard(Zone.BATTLEFIELD, playerA, "Mountain", 3);

        activateAbility(1, PhaseStep.PRECOMBAT_MAIN, playerA, "{2}{R}, Exile this card");
        waitStackResolved(1, PhaseStep.PRECOMBAT_MAIN);
        checkPermanentCount("token", 1, PhaseStep.PRECOMBAT_MAIN, playerA, "Tasha Yar, Out of Time", 1);
        attack(1, playerA, "Tasha Yar, Out of Time");

        setStrictChooseMode(true);
        setStopAt(2, PhaseStep.UPKEEP);
        execute();

        assertLife(playerB, 18);
        assertExileCount(playerA, "Tasha Yar, Out of Time", 1);
        assertPermanentCount(playerA, "Tasha Yar, Out of Time", 0);
    }

    @Test
    public void test_GrayAndAdira_CopyAfterNoncreatureSpell() {
        addCard(Zone.BATTLEFIELD, playerA, "Gray and Adira, Forever Joined");
        addCard(Zone.BATTLEFIELD, playerA, "Grizzly Bears");
        addCard(Zone.HAND, playerA, "Shock");
        addCard(Zone.BATTLEFIELD, playerA, "Mountain");

        castSpell(1, PhaseStep.PRECOMBAT_MAIN, playerA, "Shock", playerB);
        addTarget(playerA, "Grizzly Bears"); // copy target at beginning of combat

        setStrictChooseMode(true);
        setStopAt(1, PhaseStep.DECLARE_ATTACKERS);
        execute();

        assertPermanentCount(playerA, "Grizzly Bears", 2);
        assertLife(playerB, 18);
    }

    @Test
    public void test_Species8472_GainsLifePerDifferentLand() {
        addCard(Zone.HAND, playerA, "Species 8472");
        addCard(Zone.BATTLEFIELD, playerA, "Forest", 4);
        addCard(Zone.BATTLEFIELD, playerA, "Swamp");
        addCard(Zone.BATTLEFIELD, playerA, "Island");

        castSpell(1, PhaseStep.PRECOMBAT_MAIN, playerA, "Species 8472");

        setStrictChooseMode(true);
        setStopAt(1, PhaseStep.END_TURN);
        execute();

        assertLife(playerA, 20 + 3);
    }

    @Test
    public void test_JadziaDax_CounterAndGreenMana() {
        addCard(Zone.BATTLEFIELD, playerA, "Jadzia Dax, Living Legacy");
        addCard(Zone.HAND, playerA, "Llanowar Elves");

        waitStackResolved(1, PhaseStep.PRECOMBAT_MAIN);
        castSpell(1, PhaseStep.PRECOMBAT_MAIN, playerA, "Llanowar Elves");

        setStrictChooseMode(true);
        setStopAt(1, PhaseStep.END_TURN);
        execute();

        assertCounterCount(playerA, "Jadzia Dax, Living Legacy", CounterType.P1P1, 1);
        assertPermanentCount(playerA, "Llanowar Elves", 1);
    }

    @Test
    public void test_NyotaUhura_DrawOnChosenManaValue() {
        addCard(Zone.HAND, playerA, "Nyota Uhura, Communications");
        addCard(Zone.BATTLEFIELD, playerA, "Island", 3);
        addCard(Zone.HAND, playerB, "Lightning Bolt");
        addCard(Zone.BATTLEFIELD, playerB, "Mountain");

        castSpell(1, PhaseStep.PRECOMBAT_MAIN, playerA, "Nyota Uhura, Communications");
        setChoiceAmount(playerA, 1);
        castSpell(2, PhaseStep.PRECOMBAT_MAIN, playerB, "Lightning Bolt", playerA);

        setStrictChooseMode(true);
        setStopAt(2, PhaseStep.END_TURN);
        execute();

        assertHandCount(playerA, 1);
    }

    @Test
    public void test_Khan_SacrificeDrawsAndCastsFromExile() {
        addCard(Zone.EXILED, playerA, "Khan, Vengeful Heart");
        addCard(Zone.BATTLEFIELD, playerA, "Grizzly Bears");
        addCard(Zone.BATTLEFIELD, playerA, "Swamp", 4);

        castSpell(1, PhaseStep.PRECOMBAT_MAIN, playerA, "Khan, Vengeful Heart");
        setChoice(playerA, true); // sacrifice
        setChoice(playerA, "Grizzly Bears");

        setStrictChooseMode(true);
        setStopAt(1, PhaseStep.END_TURN);
        execute();

        assertPermanentCount(playerA, "Khan, Vengeful Heart", 1);
        assertGraveyardCount(playerA, "Grizzly Bears", 1);
        assertHandCount(playerA, 2);
    }

    @Test
    public void test_Quark_TreasureEachUpkeepThatCantBeSacrificed() {
        addCard(Zone.BATTLEFIELD, playerA, "Quark, Humble Proprietor");

        checkPlayableAbility("can't sacrifice Treasure", 3, PhaseStep.PRECOMBAT_MAIN, playerA, "{T}, Sacrifice this artifact", false);

        setStrictChooseMode(true);
        setStopAt(3, PhaseStep.PRECOMBAT_MAIN);
        execute();

        // one Treasure at each upkeep: A's turn 1 (no upkeep trigger on the first turn? it has one), B's turn 2, A's turn 3
        assertPermanentCount(playerA, "Treasure Token", 3);
    }

    @Test
    public void test_TargWrangler_SacrificesAfterAttacking() {
        addCard(Zone.BATTLEFIELD, playerA, "Targ Wrangler");
        addCard(Zone.BATTLEFIELD, playerA, "Grizzly Bears");

        attack(1, playerA, "Targ Wrangler");
        setChoice(playerA, "Grizzly Bears"); // nonland permanent to sacrifice

        setStrictChooseMode(true);
        setStopAt(2, PhaseStep.UPKEEP);
        execute();

        assertLife(playerB, 15);
        assertGraveyardCount(playerA, "Grizzly Bears", 1);
    }

    @Test
    public void test_EricaOrtegas_LandFromHandThenReturn() {
        addCard(Zone.BATTLEFIELD, playerA, "Erica Ortegas, Plucky Pilot");
        addCard(Zone.HAND, playerA, "Forest");
        addCard(Zone.BATTLEFIELD, playerA, "Mountain");

        attack(1, playerA, "Erica Ortegas, Plucky Pilot");
        setChoice(playerA, "Forest"); // put onto the battlefield
        addTarget(playerA, "Mountain"); // return at end step

        setStrictChooseMode(true);
        setStopAt(2, PhaseStep.UPKEEP);
        execute();

        assertPermanentCount(playerA, "Forest", 1);
        assertHandCount(playerA, "Mountain", 1);
    }

    @Test
    public void test_BradBoimler_OneMoreCounter() {
        addCard(Zone.BATTLEFIELD, playerA, "Brad Boimler, Eager Ensign");
        addCard(Zone.BATTLEFIELD, playerA, "Grizzly Bears");
        addCard(Zone.HAND, playerA, "Battlegrowth"); // put a +1/+1 counter on target creature
        addCard(Zone.BATTLEFIELD, playerA, "Forest");

        attack(1, playerA, "Brad Boimler, Eager Ensign");
        castSpell(1, PhaseStep.POSTCOMBAT_MAIN, playerA, "Battlegrowth", "Grizzly Bears");

        setStrictChooseMode(true);
        setStopAt(1, PhaseStep.END_TURN);
        execute();

        assertCounterCount(playerA, "Grizzly Bears", CounterType.P1P1, 2);
        assertLife(playerA, 22);
    }

    @Test
    public void test_GeordiLaForge_DoublesChargeCounters() {
        addCard(Zone.BATTLEFIELD, playerA, "Lt. Cmdr. Geordi La Forge");
        addCard(Zone.HAND, playerA, "Everflowing Chalice");
        addCard(Zone.BATTLEFIELD, playerA, "Island", 4);

        castSpell(1, PhaseStep.PRECOMBAT_MAIN, playerA, "Everflowing Chalice");
        setChoice(playerA, true); // multikicker once
        setChoice(playerA, false);

        setStrictChooseMode(true);
        setStopAt(1, PhaseStep.END_TURN);
        execute();

        assertCounterCount(playerA, "Everflowing Chalice", CounterType.CHARGE, 2);
    }

    @Test
    public void test_Galion_SharesItsSize() {
        addCard(Zone.BATTLEFIELD, playerA, "Galion, Elvenking's Butler");
        addCard(Zone.BATTLEFIELD, playerA, "Grizzly Bears");

        attack(1, playerA, "Galion, Elvenking's Butler");
        attack(1, playerA, "Grizzly Bears");
        addTarget(playerA, "Grizzly Bears");

        setStrictChooseMode(true);
        setStopAt(1, PhaseStep.END_COMBAT);
        execute();

        assertPowerToughness(playerA, "Grizzly Bears", 4, 4);
        assertLife(playerB, 12);
    }

    @Test
    public void test_RhovanionRampager_SacrificeThenAmass() {
        addCard(Zone.BATTLEFIELD, playerA, "Rhovanion Rampager");
        addCard(Zone.BATTLEFIELD, playerA, "Grizzly Bears");

        attack(1, playerA, "Rhovanion Rampager");
        setChoice(playerA, true);
        setChoice(playerA, "Grizzly Bears");

        setStrictChooseMode(true);
        setStopAt(1, PhaseStep.END_COMBAT);
        execute();

        assertCounterCount(playerA, "Rhovanion Rampager", CounterType.P1P1, 2);
        assertLife(playerB, 15);
    }

    @Test
    public void test_Blastoneuron_HastyCopyThenDrain() {
        addCard(Zone.HAND, playerA, "Blastoneuron");
        addCard(Zone.GRAVEYARD, playerA, "Grizzly Bears");
        addCard(Zone.BATTLEFIELD, playerA, "Swamp", 4);

        castSpell(1, PhaseStep.PRECOMBAT_MAIN, playerA, "Blastoneuron");
        addTarget(playerA, "Grizzly Bears");
        attack(1, playerA, "Grizzly Bears");

        setStrictChooseMode(true);
        setStopAt(2, PhaseStep.UPKEEP);
        execute();

        assertExileCount(playerA, "Grizzly Bears", 1);
        assertPermanentCount(playerA, "Grizzly Bears", 0);
        assertLife(playerB, 20 - 2 - 1);
        assertLife(playerA, 21);
    }

    @Test
    public void test_Worf_StealsSmallCreature() {
        addCard(Zone.HAND, playerA, "Worf, Intelligence Contractor");
        addCard(Zone.BATTLEFIELD, playerA, "Mountain", 3);
        addCard(Zone.BATTLEFIELD, playerB, "Grizzly Bears");

        castSpell(1, PhaseStep.PRECOMBAT_MAIN, playerA, "Worf, Intelligence Contractor");
        addTarget(playerA, "Grizzly Bears");
        attack(1, playerA, "Grizzly Bears");

        setStrictChooseMode(true);
        setStopAt(1, PhaseStep.END_COMBAT);
        execute();

        assertLife(playerB, 18);
        assertPermanentCount(playerA, "Grizzly Bears", 1);
        assertAbility(playerA, "Grizzly Bears", HasteAbility.getInstance(), true);
    }

    @Test
    public void test_GulDukat_DoublesLifeLoss() {
        addCard(Zone.BATTLEFIELD, playerA, "Gul Dukat, Colonial Prefect");
        addCard(Zone.HAND, playerA, "Lightning Bolt");
        addCard(Zone.BATTLEFIELD, playerA, "Mountain");

        castSpell(1, PhaseStep.PRECOMBAT_MAIN, playerA, "Lightning Bolt", playerB);

        setStrictChooseMode(true);
        setStopAt(2, PhaseStep.UPKEEP);
        execute();

        assertLife(playerB, 20 - 3 - 3);
        assertLife(playerA, 23);
    }

    @Test
    public void test_DrMcCoySurlySurgeon_ReplacesDestruction() {
        addCard(Zone.HAND, playerA, "Dr. McCoy, Surly Surgeon");
        addCard(Zone.BATTLEFIELD, playerA, "Grizzly Bears");
        addCard(Zone.BATTLEFIELD, playerA, "Plains", 4);
        addCard(Zone.HAND, playerB, "Murder");
        addCard(Zone.BATTLEFIELD, playerB, "Swamp", 3);

        castSpell(1, PhaseStep.PRECOMBAT_MAIN, playerA, "Dr. McCoy, Surly Surgeon");
        addTarget(playerA, "Grizzly Bears");
        castSpell(2, PhaseStep.PRECOMBAT_MAIN, playerB, "Murder", "Grizzly Bears");

        setStrictChooseMode(true);
        setStopAt(2, PhaseStep.END_TURN);
        execute();

        assertPermanentCount(playerA, "Grizzly Bears", 1);
        assertCounterCount(playerA, "Grizzly Bears", CounterType.P1P1, 0);
    }

    @Test
    public void test_WillRiker_TwoLandsThenSacrificed() {
        skipInitShuffling();
        addCard(Zone.LIBRARY, playerA, "Forest");
        addCard(Zone.LIBRARY, playerA, "Grizzly Bears");
        addCard(Zone.LIBRARY, playerA, "Island");
        addCard(Zone.BATTLEFIELD, playerA, "Will Riker, First in the Field");

        setStrictChooseMode(true);
        setStopAt(1, PhaseStep.POSTCOMBAT_MAIN);
        execute();

        assertPermanentCount(playerA, "Island", 1);
        assertPermanentCount(playerA, "Forest", 1);
    }

    @Test
    public void test_WillRiker_LandsSacrificedAtEndStep() {
        skipInitShuffling();
        addCard(Zone.LIBRARY, playerA, "Forest");
        addCard(Zone.LIBRARY, playerA, "Island");
        addCard(Zone.BATTLEFIELD, playerA, "Will Riker, First in the Field");

        setStrictChooseMode(true);
        setStopAt(2, PhaseStep.UPKEEP);
        execute();

        assertPermanentCount(playerA, "Island", 0);
        assertGraveyardCount(playerA, "Island", 1);
        assertGraveyardCount(playerA, "Forest", 1);
    }

    @Test
    public void test_ZeframCochrane_CastsArtifactFromLibraryTop() {
        skipInitShuffling();
        addCard(Zone.LIBRARY, playerA, "Ornithopter");
        addCard(Zone.BATTLEFIELD, playerA, "Zefram Cochrane, Warp Pioneer");

        castSpell(1, PhaseStep.PRECOMBAT_MAIN, playerA, "Ornithopter");

        setStrictChooseMode(true);
        setStopAt(1, PhaseStep.END_TURN);
        execute();

        assertPermanentCount(playerA, "Ornithopter", 1);
    }

    @Test
    public void test_MilesOBrien_ReturnDrawsAtEndStep() {
        addCard(Zone.HAND, playerA, "Miles O'Brien, Transporter Ops");
        addCard(Zone.BATTLEFIELD, playerA, "Grizzly Bears");
        addCard(Zone.BATTLEFIELD, playerA, "Plains", 3);

        castSpell(1, PhaseStep.PRECOMBAT_MAIN, playerA, "Miles O'Brien, Transporter Ops");
        addTarget(playerA, "Grizzly Bears");

        setStrictChooseMode(true);
        setStopAt(2, PhaseStep.UPKEEP);
        execute();

        assertHandCount(playerA, "Grizzly Bears", 1);
        assertHandCount(playerA, 2);
    }

    @Test
    public void test_SilvanReveler_DiscardedLandEnters() {
        skipInitShuffling();
        addCard(Zone.LIBRARY, playerA, "Island");
        addCard(Zone.HAND, playerA, "Silvan Reveler");
        addCard(Zone.BATTLEFIELD, playerA, "Forest", 2);
        addCard(Zone.BATTLEFIELD, playerA, "Island", 2);

        castSpell(1, PhaseStep.PRECOMBAT_MAIN, playerA, "Silvan Reveler");

        setStrictChooseMode(true);
        setStopAt(1, PhaseStep.END_TURN);
        execute();

        assertPermanentCount(playerA, "Island", 3);
        assertTappedCount("Island", true, 3);
    }

    @Test
    public void test_Rutherford_TakesArtifact() {
        skipInitShuffling();
        addCard(Zone.LIBRARY, playerA, "Ornithopter");
        addCard(Zone.LIBRARY, playerA, "Grizzly Bears", 5);
        addCard(Zone.HAND, playerA, "Rutherford, Upgraded Ensign");
        addCard(Zone.BATTLEFIELD, playerA, "Plains", 3);

        castSpell(1, PhaseStep.PRECOMBAT_MAIN, playerA, "Rutherford, Upgraded Ensign");
        setChoice(playerA, true);
        addTarget(playerA, "Ornithopter");

        setStrictChooseMode(true);
        setStopAt(1, PhaseStep.END_TURN);
        execute();

        assertHandCount(playerA, "Ornithopter", 1);
    }

    @Test
    public void test_Gollum_ChosenModesOnlyOnce() {
        addCard(Zone.HAND, playerA, "Gollum, Riddle Master");
        addCard(Zone.BATTLEFIELD, playerA, "Swamp", 2);
        addCard(Zone.HAND, playerB, "Lightning Bolt", 2);
        addCard(Zone.BATTLEFIELD, playerB, "Mountain", 2);

        castSpell(1, PhaseStep.PRECOMBAT_MAIN, playerA, "Gollum, Riddle Master");
        setChoice(playerA, "Odd");
        castSpell(2, PhaseStep.PRECOMBAT_MAIN, playerB, "Lightning Bolt", playerA);
        setModeChoice(playerA, "3"); // draw
        waitStackResolved(2, PhaseStep.PRECOMBAT_MAIN);
        castSpell(2, PhaseStep.PRECOMBAT_MAIN, playerB, "Lightning Bolt", playerA);
        setModeChoice(playerA, "2"); // drain (draw was already chosen)

        setStrictChooseMode(true);
        setStopAt(2, PhaseStep.END_TURN);
        execute();

        assertHandCount(playerA, 1);
        assertLife(playerB, 18);
        assertLife(playerA, 20 - 3 - 3 + 2);
    }

    @Test
    public void test_OverflowSubmatrix_CastFromGraveyardWithFinality() {
        addCard(Zone.BATTLEFIELD, playerA, "Overflow Submatrix");
        addCard(Zone.GRAVEYARD, playerA, "Ornithopter");

        castSpell(1, PhaseStep.PRECOMBAT_MAIN, playerA, "Ornithopter");

        setStrictChooseMode(true);
        setStopAt(1, PhaseStep.END_TURN);
        execute();

        assertPermanentCount(playerA, "Ornithopter", 1);
        assertCounterCount(playerA, "Ornithopter", CounterType.FINALITY, 1);
    }

    @Test
    public void test_DominionSaboteur_CopiesWithCountersNotLegendary() {
        addCard(Zone.HAND, playerA, "Dominion Saboteur");
        addCard(Zone.BATTLEFIELD, playerA, "Island", 5);
        addCard(Zone.BATTLEFIELD, playerB, "Jadzia Dax, Living Legacy");

        // B's Jadzia gets a counter in B's first main phase (turn 2)
        castSpell(3, PhaseStep.POSTCOMBAT_MAIN, playerA, "Dominion Saboteur");
        setChoice(playerA, true);
        setChoice(playerA, "Jadzia Dax, Living Legacy");

        setStrictChooseMode(true);
        setStopAt(3, PhaseStep.END_TURN);
        execute();

        assertPermanentCount(playerA, "Jadzia Dax, Living Legacy", 1);
        assertCounterCount(playerA, "Jadzia Dax, Living Legacy", CounterType.P1P1, 1);
    }

    @Test
    public void test_Bifur_CounterOnEnter() {
        addCard(Zone.HAND, playerA, "Bifur, Melodic Rider");
        addCard(Zone.BATTLEFIELD, playerA, "Mountain", 6);

        castSpell(1, PhaseStep.PRECOMBAT_MAIN, playerA, "Bifur, Melodic Rider");
        addTarget(playerA, "Bifur, Melodic Rider");

        setStrictChooseMode(true);
        setStopAt(1, PhaseStep.END_TURN);
        execute();

        assertCounterCount(playerA, "Bifur, Melodic Rider", CounterType.P1P1, 1);
    }

    @Test
    public void test_Caretaker_CastsOpponentsCardAfterDilemma() {
        skipInitShuffling();
        addCard(Zone.BATTLEFIELD, playerA, "The Caretaker");
        addCard(Zone.HAND, playerA, "Boros Charm");
        addCard(Zone.BATTLEFIELD, playerA, "Mountain");
        addCard(Zone.BATTLEFIELD, playerA, "Plains");
        addCard(Zone.LIBRARY, playerB, "Grizzly Bears");
        addCard(Zone.LIBRARY, playerB, "Forest");

        castSpell(1, PhaseStep.PRECOMBAT_MAIN, playerA, "Boros Charm");
        setModeChoice(playerA, "2");
        addTarget(playerA, playerB);
        setChoice(playerA, true); // cast Grizzly Bears for free

        setStrictChooseMode(true);
        setStopAt(2, PhaseStep.UPKEEP);
        execute();

        assertPermanentCount(playerA, "Grizzly Bears", 1);
        assertExileCount(playerB, "Forest", 1);
    }

    @Test
    public void test_EnsignChekov_PlaysOpponentsLand() {
        skipInitShuffling();
        addCard(Zone.HAND, playerA, "Ensign Pavel Chekov");
        addCard(Zone.BATTLEFIELD, playerA, "Island", 3);
        addCard(Zone.BATTLEFIELD, playerA, "Swamp");
        addCard(Zone.LIBRARY, playerB, "Mountain");
        addCard(Zone.LIBRARY, playerB, "Grizzly Bears");

        castSpell(1, PhaseStep.PRECOMBAT_MAIN, playerA, "Ensign Pavel Chekov");
        setChoice(playerA, "Mountain");
        playLand(1, PhaseStep.POSTCOMBAT_MAIN, playerA, "Mountain");

        setStrictChooseMode(true);
        setStopAt(1, PhaseStep.END_TURN);
        execute();

        assertPermanentCount(playerA, "Mountain", 1);
        assertExileCount(playerB, "Grizzly Bears", 1);
    }

    @Test
    public void test_Sisko_ActivatedAbilityCastsByOfficerCount() {
        // Sisko is the only Officer: spells with mana value 1 or less
        skipInitShuffling();
        addCard(Zone.BATTLEFIELD, playerA, "Captain Benjamin Sisko");
        addCard(Zone.LIBRARY, playerA, "Grizzly Bears", 2);
        addCard(Zone.LIBRARY, playerA, "Ornithopter");
        addCard(Zone.LIBRARY, playerA, "Island", 2);
        addCard(Zone.BATTLEFIELD, playerA, "Plains");
        addCard(Zone.BATTLEFIELD, playerA, "Island");
        addCard(Zone.BATTLEFIELD, playerA, "Swamp");
        addCard(Zone.BATTLEFIELD, playerA, "Mountain");
        addCard(Zone.BATTLEFIELD, playerA, "Forest", 3);

        activateAbility(1, PhaseStep.PRECOMBAT_MAIN, playerA, "{2}{W}{U}{B}{R}{G}, {T}");
        setChoice(playerA, true); // cast Ornithopter for free

        setStrictChooseMode(true);
        setStopAt(1, PhaseStep.END_TURN);
        execute();

        assertPermanentCount(playerA, "Ornithopter", 1);
        assertExileCount(playerA, "Grizzly Bears", 2);
    }
}
