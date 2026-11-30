package org.mage.test.cards.single.trk;

import mage.abilities.keyword.ChangelingAbility;
import mage.abilities.keyword.HexproofAbility;
import mage.abilities.keyword.IndestructibleAbility;
import mage.abilities.keyword.MenaceAbility;
import mage.constants.CardType;
import mage.constants.PhaseStep;
import mage.constants.Zone;
import mage.counters.CounterType;
import org.junit.Test;
import org.mage.test.player.TestPlayer;
import org.mage.test.serverside.base.CardTestPlayerBase;

/**
 * Sagas, spells, enchantments and artifacts among the Pioneer cards completed on 30 November 2026.
 *
 * @author Thoughtseize
 */
public class PioneerSpellsAndArtifactsTest extends CardTestPlayerBase {

    @Test
    public void test_TheMeasureOfAMan_ExileClueReturn() {
        addCard(Zone.HAND, playerA, "The Measure of a Man");
        addCard(Zone.BATTLEFIELD, playerA, "Plains", 3);
        addCard(Zone.BATTLEFIELD, playerB, "Grizzly Bears");

        castSpell(1, PhaseStep.PRECOMBAT_MAIN, playerA, "The Measure of a Man");
        addTarget(playerA, "Grizzly Bears");
        checkExileCount("exiled", 1, PhaseStep.POSTCOMBAT_MAIN, playerB, "Grizzly Bears", 1);

        setStrictChooseMode(true);
        setStopAt(5, PhaseStep.POSTCOMBAT_MAIN);
        execute();

        assertPermanentCount(playerA, "Clue Token", 1);
        assertPermanentCount(playerB, "Grizzly Bears", 1);
        assertLife(playerA, 22);
        assertGraveyardCount(playerA, "The Measure of a Man", 1);
    }

    @Test
    public void test_ThoseOldScientists_Loot() {
        skipInitShuffling();
        addCard(Zone.LIBRARY, playerA, "Island", 2);
        addCard(Zone.HAND, playerA, "Those Old Scientists");
        addCard(Zone.BATTLEFIELD, playerA, "Island", 3);

        castSpell(1, PhaseStep.PRECOMBAT_MAIN, playerA, "Those Old Scientists");

        setStrictChooseMode(true);
        setStopAt(1, PhaseStep.END_TURN);
        execute();

        assertGraveyardCount(playerA, "Island", 2);
        assertHandCount(playerA, 0);
    }

    @Test
    public void test_OldFatSpider_Hexproof() {
        addCard(Zone.HAND, playerA, "Old Fat Spider Can't See Me");
        addCard(Zone.BATTLEFIELD, playerA, "Island", 3);
        addCard(Zone.BATTLEFIELD, playerA, "Grizzly Bears");

        castSpell(1, PhaseStep.PRECOMBAT_MAIN, playerA, "Old Fat Spider Can't See Me");
        addTarget(playerA, "Grizzly Bears");

        setStrictChooseMode(true);
        setStopAt(1, PhaseStep.END_TURN);
        execute();

        assertAbility(playerA, "Grizzly Bears", HexproofAbility.getInstance(), true);
    }

    @Test
    public void test_AllGoodThings_TenLifeWhenExiledShareAType() {
        skipInitShuffling();
        addCard(Zone.HAND, playerA, "All Good Things...");
        addCard(Zone.BATTLEFIELD, playerA, "Forest", 3);
        addCard(Zone.BATTLEFIELD, playerA, "Island", 2);
        addCard(Zone.LIBRARY, playerA, "Island", 20);

        castSpell(1, PhaseStep.PRECOMBAT_MAIN, playerA, "All Good Things...");
        setChoice(playerA, "Island"); // chapter I: exile a card from hand
        setChoice(playerA, "Island", 2); // chapters II, III

        setStrictChooseMode(true);
        setStopAt(7, PhaseStep.POSTCOMBAT_MAIN);
        execute();

        assertExileCount(playerA, "Island", 3);
        assertLife(playerA, 30);
    }

    @Test
    public void test_RoadsGoEverEverOn_PlainsAndLife() {
        addCard(Zone.HAND, playerA, "Roads Go Ever, Ever On");
        addCard(Zone.BATTLEFIELD, playerA, "Plains", 2);
        addCard(Zone.LIBRARY, playerA, "Plains", 2);

        castSpell(1, PhaseStep.PRECOMBAT_MAIN, playerA, "Roads Go Ever, Ever On");
        addTarget(playerA, "Plains", 2);
        setChoice(playerA, "Plains"); // chapter II

        setStrictChooseMode(true);
        setStopAt(3, PhaseStep.POSTCOMBAT_MAIN);
        execute();

        assertLife(playerA, 22);
        assertExileCount(playerA, "Plains", 1);
        assertHandCount(playerA, "Plains", 1);
    }

    @Test
    public void test_TheWrathOfKhan_DamageThenSteal() {
        addCard(Zone.HAND, playerA, "The Wrath of Khan");
        addCard(Zone.BATTLEFIELD, playerA, "Mountain", 3);
        addCard(Zone.BATTLEFIELD, playerB, "Hill Giant"); // 3/3

        castSpell(1, PhaseStep.PRECOMBAT_MAIN, playerA, "The Wrath of Khan");
        addTarget(playerA, "Hill Giant");

        setStrictChooseMode(true);
        setStopAt(1, PhaseStep.END_TURN);
        execute();

        assertGraveyardCount(playerB, "Hill Giant", 1);
    }

    @Test
    public void test_TheWrathOfKhan_StealsSurvivor() {
        addCard(Zone.HAND, playerA, "The Wrath of Khan");
        addCard(Zone.BATTLEFIELD, playerA, "Mountain", 3);
        addCard(Zone.BATTLEFIELD, playerB, "Siege Mastodon"); // 3/5

        castSpell(1, PhaseStep.PRECOMBAT_MAIN, playerA, "The Wrath of Khan");
        addTarget(playerA, "Siege Mastodon");
        attack(1, playerA, "Siege Mastodon");

        setStrictChooseMode(true);
        setStopAt(1, PhaseStep.END_COMBAT);
        execute();

        assertLife(playerB, 17);
    }

    @Test
    public void test_TheInnerLight_ReturnCreature() {
        addCard(Zone.HAND, playerA, "The Inner Light");
        addCard(Zone.GRAVEYARD, playerA, "Grizzly Bears");
        addCard(Zone.BATTLEFIELD, playerA, "Forest", 3);
        addCard(Zone.BATTLEFIELD, playerA, "Plains", 2);

        castSpell(1, PhaseStep.PRECOMBAT_MAIN, playerA, "The Inner Light");
        addTarget(playerA, "Grizzly Bears");

        setStrictChooseMode(true);
        setStopAt(1, PhaseStep.END_TURN);
        execute();

        assertPermanentCount(playerA, "Grizzly Bears", 1);
    }

    @Test
    public void test_MirrorUniverseIntrusion_CopyWithMenace() {
        addCard(Zone.HAND, playerA, "Mirror Universe Intrusion");
        addCard(Zone.BATTLEFIELD, playerA, "Island", 2);
        addCard(Zone.BATTLEFIELD, playerA, "Swamp");
        addCard(Zone.BATTLEFIELD, playerB, "Grizzly Bears");

        castSpell(1, PhaseStep.PRECOMBAT_MAIN, playerA, "Mirror Universe Intrusion");
        setChoice(playerA, false); // no kicker
        addTarget(playerA, "Grizzly Bears");

        setStrictChooseMode(true);
        setStopAt(1, PhaseStep.END_TURN);
        execute();

        assertPermanentCount(playerA, "Grizzly Bears", 1);
        assertAbility(playerA, "Grizzly Bears", new MenaceAbility(false), true);
    }

    @Test
    public void test_MirrorUniverseIntrusion_KickedCopiesAll() {
        addCard(Zone.HAND, playerA, "Mirror Universe Intrusion");
        addCard(Zone.BATTLEFIELD, playerA, "Island", 5);
        addCard(Zone.BATTLEFIELD, playerA, "Swamp", 4);
        addCard(Zone.BATTLEFIELD, playerB, "Grizzly Bears");
        addCard(Zone.BATTLEFIELD, playerB, "Hill Giant");

        castSpell(1, PhaseStep.PRECOMBAT_MAIN, playerA, "Mirror Universe Intrusion");
        setChoice(playerA, true); // kicker
        addTarget(playerA, playerB);

        setStrictChooseMode(true);
        setStopAt(1, PhaseStep.END_TURN);
        execute();

        assertPermanentCount(playerA, "Grizzly Bears", 1);
        assertPermanentCount(playerA, "Hill Giant", 1);
    }

    @Test
    public void test_DominionInfiltration_HastyChangelingCopy() {
        addCard(Zone.HAND, playerA, "Dominion Infiltration");
        addCard(Zone.BATTLEFIELD, playerA, "Mountain", 4);
        addCard(Zone.BATTLEFIELD, playerB, "Grizzly Bears");

        castSpell(1, PhaseStep.PRECOMBAT_MAIN, playerA, "Dominion Infiltration");
        setChoiceAmount(playerA, 1); // X = 1
        addTarget(playerA, "Grizzly Bears");
        attack(1, playerA, "Grizzly Bears");

        setStrictChooseMode(true);
        setStopAt(2, PhaseStep.UPKEEP);
        execute();

        assertLife(playerB, 18);
        assertPermanentCount(playerA, "Grizzly Bears", 0);
    }

    @Test
    public void test_RulesOfAcquisition_ThirdRule() {
        addCard(Zone.HAND, playerA, "Rules of Acquisition");
        addCard(Zone.BATTLEFIELD, playerA, "Island", 5);
        addCard(Zone.BATTLEFIELD, playerB, "Grizzly Bears");

        castSpell(1, PhaseStep.PRECOMBAT_MAIN, playerA, "Rules of Acquisition");
        setModeChoice(playerA, "1");
        addTarget(playerA, "Grizzly Bears");

        setStrictChooseMode(true);
        setStopAt(1, PhaseStep.END_TURN);
        execute();

        assertPermanentCount(playerA, "Grizzly Bears", 1);
        assertHandCount(playerB, 3);
    }

    @Test
    public void test_RulesOfAcquisition_NinetyEighthRule() {
        addCard(Zone.HAND, playerA, "Rules of Acquisition");
        addCard(Zone.BATTLEFIELD, playerA, "Island", 5);
        addCard(Zone.BATTLEFIELD, playerA, "Grizzly Bears");

        castSpell(1, PhaseStep.PRECOMBAT_MAIN, playerA, "Rules of Acquisition");
        setModeChoice(playerA, "2");
        addTarget(playerA, playerB);
        addTarget(playerA, "Grizzly Bears");

        setStrictChooseMode(true);
        setStopAt(1, PhaseStep.END_TURN);
        execute();

        assertPermanentCount(playerB, "Grizzly Bears", 1);
        assertHandCount(playerA, 3);
    }

    @Test
    public void test_UncoverTheMoonLetters_DrawManaSpent() {
        skipInitShuffling();
        addCard(Zone.BATTLEFIELD, playerA, "Uncover the Moon-Letters");
        addCard(Zone.HAND, playerA, "Divination"); // {2}{U}: draw two
        addCard(Zone.BATTLEFIELD, playerA, "Island", 3);
        addCard(Zone.LIBRARY, playerA, "Island", 10);

        castSpell(1, PhaseStep.PRECOMBAT_MAIN, playerA, "Divination");
        setChoice(playerA, true); // draw 3
        setChoice(playerA, "Island", 2); // discard two

        setStrictChooseMode(true);
        setStopAt(1, PhaseStep.END_TURN);
        execute();

        assertHandCount(playerA, 3 + 2 - 2);
        assertGraveyardCount(playerA, "Island", 2);
    }

    @Test
    public void test_SupperForSpiders_StealsTodaysDead() {
        addCard(Zone.HAND, playerA, "Lightning Bolt");
        addCard(Zone.HAND, playerA, "Supper for Spiders");
        addCard(Zone.BATTLEFIELD, playerA, "Mountain");
        addCard(Zone.BATTLEFIELD, playerA, "Swamp", 4);
        addCard(Zone.BATTLEFIELD, playerB, "Grizzly Bears");

        castSpell(1, PhaseStep.PRECOMBAT_MAIN, playerA, "Lightning Bolt", "Grizzly Bears");
        waitStackResolved(1, PhaseStep.PRECOMBAT_MAIN);
        castSpell(1, PhaseStep.PRECOMBAT_MAIN, playerA, "Supper for Spiders");
        waitStackResolved(1, PhaseStep.PRECOMBAT_MAIN);
        activateAbility(1, PhaseStep.POSTCOMBAT_MAIN, playerA, "{2}, {T}, Sacrifice this artifact");

        setStrictChooseMode(true);
        setStopAt(1, PhaseStep.END_TURN);
        execute();

        assertGraveyardCount(playerB, "Grizzly Bears", 1);
        assertLife(playerA, 23);
    }

    @Test
    public void test_BranchingTimeline_PermanentsEnter() {
        skipInitShuffling();
        addCard(Zone.LIBRARY, playerA, "Lightning Bolt");
        addCard(Zone.LIBRARY, playerA, "Grizzly Bears");
        addCard(Zone.HAND, playerA, "Branching Timeline");
        addCard(Zone.BATTLEFIELD, playerA, "Forest", 6);
        addCard(Zone.BATTLEFIELD, playerA, "Island");
        addCard(Zone.BATTLEFIELD, playerA, "Swamp");

        castSpell(1, PhaseStep.PRECOMBAT_MAIN, playerA, "Branching Timeline");

        setStrictChooseMode(true);
        setStopAt(1, PhaseStep.END_TURN);
        execute();

        assertPermanentCount(playerA, "Grizzly Bears", 1);
        assertGraveyardCount(playerA, "Lightning Bolt", 0);
    }

    @Test
    public void test_FirstContact_FirstSpellGainsLife() {
        skipInitShuffling();
        addCard(Zone.LIBRARY, playerA, "Grizzly Bears");
        addCard(Zone.LIBRARY, playerA, "Island", 3);
        addCard(Zone.HAND, playerA, "First Contact");
        addCard(Zone.BATTLEFIELD, playerA, "Forest", 2);

        castSpell(1, PhaseStep.PRECOMBAT_MAIN, playerA, "First Contact");
        setChoice(playerA, "Grizzly Bears");

        setStrictChooseMode(true);
        setStopAt(1, PhaseStep.END_TURN);
        execute();

        assertHandCount(playerA, "Grizzly Bears", 1);
        assertLife(playerA, 22);
    }

    @Test
    public void test_TheNeedsOfTheMany_Protection() {
        addCard(Zone.HAND, playerA, "The Needs of the Many");
        addCard(Zone.BATTLEFIELD, playerA, "Plains", 2);
        addCard(Zone.BATTLEFIELD, playerA, "Grizzly Bears");
        addCard(Zone.BATTLEFIELD, playerA, "Hill Giant");

        castSpell(1, PhaseStep.PRECOMBAT_MAIN, playerA, "The Needs of the Many");
        setChoice(playerA, "Grizzly Bears"); // sacrifice

        setStrictChooseMode(true);
        setStopAt(1, PhaseStep.END_TURN);
        execute();

        assertGraveyardCount(playerA, "Grizzly Bears", 1);
        assertExileCount(playerA, "The Needs of the Many", 1);
        assertAbility(playerA, "Hill Giant", IndestructibleAbility.getInstance(), true);
    }

    @Test
    public void test_BrazenBluff_OpponentDoesntExile() {
        addCard(Zone.HAND, playerA, "Brazen Bluff");
        addCard(Zone.HAND, playerA, "Divination");
        addCard(Zone.BATTLEFIELD, playerA, "Mountain", 2);
        addCard(Zone.HAND, playerB, "Shock");
        addCard(Zone.BATTLEFIELD, playerB, "Mountain");

        castSpell(2, PhaseStep.PRECOMBAT_MAIN, playerB, "Shock", playerA);
        castSpell(2, PhaseStep.PRECOMBAT_MAIN, playerA, "Brazen Bluff", "Shock", "Shock");
        setChoice(playerB, false); // don't exile Shock
        setChoice(playerA, true); // cast Divination for free

        setStrictChooseMode(true);
        setStopAt(2, PhaseStep.END_TURN);
        execute();

        assertGraveyardCount(playerA, "Divination", 1);
        assertLife(playerA, 18);
    }

    @Test
    public void test_VulcanMindMeld_BothSidesExile() {
        addCard(Zone.HAND, playerA, "Vulcan Mind-Meld");
        addCard(Zone.BATTLEFIELD, playerA, "Island");

        castSpell(1, PhaseStep.PRECOMBAT_MAIN, playerA, "Vulcan Mind-Meld");
        addTarget(playerA, playerB);

        setStrictChooseMode(true);
        setStopAt(1, PhaseStep.END_TURN);
        execute();

        assertExileCount(playerA, 1);
        assertExileCount(playerB, 2);
    }

    @Test
    public void test_ExploratoryMission_LandfallExiles() {
        skipInitShuffling();
        addCard(Zone.LIBRARY, playerA, "Ornithopter");
        addCard(Zone.BATTLEFIELD, playerA, "Exploratory Mission");
        addCard(Zone.HAND, playerA, "Mountain");

        playLand(1, PhaseStep.PRECOMBAT_MAIN, playerA, "Mountain");
        castSpell(1, PhaseStep.POSTCOMBAT_MAIN, playerA, "Ornithopter");

        setStrictChooseMode(true);
        setStopAt(1, PhaseStep.END_TURN);
        execute();

        assertCounterCount(playerA, "Exploratory Mission", CounterType.QUEST, 1);
        assertPermanentCount(playerA, "Ornithopter", 1);
    }

    @Test
    public void test_PeaceInOurTime_DrawMeansNoAttack() {
        addCard(Zone.BATTLEFIELD, playerA, "Peace in Our Time");
        addCard(Zone.BATTLEFIELD, playerB, "Grizzly Bears");

        setChoice(playerA, false); // A doesn't draw at the beginning of combat on turn 1
        setChoice(playerB, true); // B draws at the beginning of combat on turn 2

        setStrictChooseMode(true);
        setStopAt(2, PhaseStep.END_TURN);
        execute();

        assertCounterCount(playerA, "Peace in Our Time", CounterType.PEACE, 1);
        assertHandCount(playerB, 2); // draw step and Peace in Our Time
        assertLife(playerA, 20);
    }

    @Test
    public void test_PeaceInOurTime_DeclineAndAttack() {
        addCard(Zone.BATTLEFIELD, playerA, "Peace in Our Time");
        addCard(Zone.BATTLEFIELD, playerB, "Grizzly Bears");

        setChoice(playerA, false);
        setChoice(playerB, false);
        attack(2, playerB, "Grizzly Bears");

        setStrictChooseMode(true);
        setStopAt(2, PhaseStep.END_TURN);
        execute();

        assertCounterCount(playerA, "Peace in Our Time", CounterType.PEACE, 0);
        assertLife(playerA, 18);
    }

    @Test
    public void test_IsolinearProcessor_Loots() {
        skipInitShuffling();
        addCard(Zone.LIBRARY, playerA, "Island");
        addCard(Zone.BATTLEFIELD, playerA, "Isolinear Processor");
        addCard(Zone.BATTLEFIELD, playerA, "Island", 2);

        activateAbility(1, PhaseStep.PRECOMBAT_MAIN, playerA, "{2}, {T}: Draw");

        setStrictChooseMode(true);
        setStopAt(1, PhaseStep.END_TURN);
        execute();

        assertGraveyardCount(playerA, "Island", 1);
    }

    @Test
    public void test_GenesisDevice_FetchesBasic() {
        addCard(Zone.HAND, playerA, "Genesis Device");
        addCard(Zone.BATTLEFIELD, playerA, "Forest", 3);
        addCard(Zone.LIBRARY, playerA, "Plains");

        castSpell(1, PhaseStep.PRECOMBAT_MAIN, playerA, "Genesis Device");
        addTarget(playerA, "Plains");

        setStrictChooseMode(true);
        setStopAt(1, PhaseStep.END_TURN);
        execute();

        assertPermanentCount(playerA, "Plains", 1);
        assertTappedCount("Plains", true, 1);
    }

    @Test
    public void test_Combadge_CopyOnCast() {
        addCard(Zone.HAND, playerA, "Combadge");
        addCard(Zone.BATTLEFIELD, playerA, "Island", 3);

        castSpell(1, PhaseStep.PRECOMBAT_MAIN, playerA, "Combadge");

        setStrictChooseMode(true);
        setStopAt(1, PhaseStep.END_TURN);
        execute();

        assertPermanentCount(playerA, "Combadge", 2);
    }

    @Test
    public void test_Gwyndala_EntersEquipped() {
        addCard(Zone.HAND, playerA, "Gwyndala, the Progeny");
        addCard(Zone.BATTLEFIELD, playerA, "Island", 2);

        castSpell(1, PhaseStep.PRECOMBAT_MAIN, playerA, "Gwyndala, the Progeny");

        setStrictChooseMode(true);
        setStopAt(1, PhaseStep.END_TURN);
        execute();

        assertPermanentCount(playerA, "Neuroflux Heirloom", 1);
        assertPowerToughness(playerA, "Gwyndala, the Progeny", 2, 2);
    }

    @Test
    public void test_Marooned_TapsAndHolds() {
        addCard(Zone.HAND, playerA, "Marooned");
        addCard(Zone.BATTLEFIELD, playerA, "Island", 4);
        addCard(Zone.BATTLEFIELD, playerB, "Grizzly Bears");

        castSpell(1, PhaseStep.PRECOMBAT_MAIN, playerA, "Marooned", "Grizzly Bears");
        setChoice(playerA, true); // pay {3}

        setStrictChooseMode(true);
        setStopAt(3, PhaseStep.PRECOMBAT_MAIN);
        execute();

        assertTapped("Grizzly Bears", true);
    }

    @Test
    public void test_Scotty_BeamsUpInstantFromGraveyard() {
        addCard(Zone.BATTLEFIELD, playerA, "Scotty, Miracle Worker");
        addCard(Zone.BATTLEFIELD, playerA, "Grizzly Bears");
        addCard(Zone.GRAVEYARD, playerA, "Lightning Bolt");
        addCard(Zone.BATTLEFIELD, playerA, "Mountain");

        activateAbility(1, PhaseStep.PRECOMBAT_MAIN, playerA, "Beam me up {R}", playerB);
        setChoice(playerA, "Grizzly Bears"); // beam up the Bears, not Scotty

        setStrictChooseMode(true);
        setStopAt(1, PhaseStep.END_TURN);
        execute();

        assertLife(playerB, 17);
        assertHandCount(playerA, "Grizzly Bears", 1);
        assertExileCount(playerA, "Lightning Bolt", 1);
    }

    @Test
    public void test_HMSBounty_FindsWhale() {
        addCard(Zone.HAND, playerA, "H.M.S. Bounty, Unlikely Timeship");
        addCard(Zone.BATTLEFIELD, playerA, "Island", 5);
        addCard(Zone.LIBRARY, playerA, "Narwhal");

        castSpell(1, PhaseStep.PRECOMBAT_MAIN, playerA, "H.M.S. Bounty, Unlikely Timeship");
        setChoice(playerA, true);
        addTarget(playerA, "Narwhal");

        setStrictChooseMode(true);
        setStopAt(1, PhaseStep.END_TURN);
        execute();

        assertHandCount(playerA, "Narwhal", 1);
    }

    @Test
    public void test_TheHolodeck_PlaysFromGraveyardOncePerTurn() {
        addCard(Zone.BATTLEFIELD, playerA, "The Holodeck");
        addCard(Zone.GRAVEYARD, playerA, "Ornithopter", 2);

        castSpell(1, PhaseStep.PRECOMBAT_MAIN, playerA, "Ornithopter");
        checkPlayableAbility("once", 1, PhaseStep.POSTCOMBAT_MAIN, playerA, "Cast Ornithopter", false);

        setStrictChooseMode(true);
        setStopAt(1, PhaseStep.END_TURN);
        execute();

        assertPermanentCount(playerA, "Ornithopter", 1);
    }

    @Test
    public void test_HeirloomEpic_TapCreaturesInsteadOfMana() {
        skipInitShuffling();
        addCard(Zone.BATTLEFIELD, playerA, "Heirloom Epic");
        addCard(Zone.BATTLEFIELD, playerA, "Grizzly Bears", 3);
        addCard(Zone.BATTLEFIELD, playerA, "Island");

        activateAbility(1, PhaseStep.PRECOMBAT_MAIN, playerA, "{4}, {T}: Draw a card");
        setChoice(playerA, "Grizzly Bears", 3);

        setStrictChooseMode(true);
        setStopAt(1, PhaseStep.END_TURN);
        execute();

        assertHandCount(playerA, 1);
        assertTappedCount("Grizzly Bears", true, 3);
        assertTappedCount("Island", true, 1);
    }

    @Test
    public void test_QStackingTheDeck_CopiesExiledCard() {
        addCard(Zone.HAND, playerA, "Q, Stacking the Deck");
        addCard(Zone.HAND, playerA, "Island");
        addCard(Zone.BATTLEFIELD, playerA, "Mountain", 4);
        addCard(Zone.LIBRARY, playerA, "Ornithopter");

        castSpell(1, PhaseStep.PRECOMBAT_MAIN, playerA, "Q, Stacking the Deck");
        activateAbility(1, PhaseStep.POSTCOMBAT_MAIN, playerA, "Exile a card from your hand");
        setChoice(playerA, "Island");
        setChoice(playerA, true); // cast the copy

        setStrictChooseMode(true);
        setStopAt(1, PhaseStep.END_TURN);
        execute();

        assertExileCount(playerA, "Ornithopter", 1);
        assertPermanentCount(playerA, "Ornithopter", 1);
    }

    @Test
    public void test_SecretOfBloodbending_ExilesItself() {
        addCard(Zone.HAND, playerA, "Secret of Bloodbending");
        addCard(Zone.BATTLEFIELD, playerA, "Island", 4);

        castSpell(1, PhaseStep.PRECOMBAT_MAIN, playerA, "Secret of Bloodbending");
        setChoice(playerA, false); // don't waterbend
        addTarget(playerA, playerB);

        setStrictChooseMode(true);
        setStopAt(1, PhaseStep.END_TURN);
        execute();

        assertExileCount(playerA, "Secret of Bloodbending", 1);
    }

    @Test
    public void test_Dathon_DrawAndSagaDamage() {
        skipInitShuffling();
        addCard(Zone.BATTLEFIELD, playerA, "Dathon, His Heart Open");
        addCard(Zone.HAND, playerA, "Those Old Scientists");
        addCard(Zone.BATTLEFIELD, playerA, "Island", 3);
        addCard(Zone.LIBRARY, playerA, "Island", 5);

        castSpell(1, PhaseStep.PRECOMBAT_MAIN, playerA, "Those Old Scientists");
        setChoice(playerA, "Island", 2); // chapter I discard

        setStrictChooseMode(true);
        setStopAt(1, PhaseStep.END_TURN);
        execute();

        assertLife(playerB, 18);
        assertHandCount(playerA, 1);
    }

    @Test
    public void test_Marooned_EnchantedCreatureCantBeBeamedUp() {
        addCard(Zone.BATTLEFIELD, playerA, "Scotty, Miracle Worker");
        addCard(Zone.BATTLEFIELD, playerA, "Grizzly Bears");
        addCard(Zone.HAND, playerA, "Marooned");
        addCard(Zone.GRAVEYARD, playerA, "Lightning Bolt");
        addCard(Zone.BATTLEFIELD, playerA, "Mountain");
        addCard(Zone.BATTLEFIELD, playerA, "Island");

        castSpell(1, PhaseStep.PRECOMBAT_MAIN, playerA, "Marooned", "Grizzly Bears");
        setChoice(playerA, false); // don't pay {3}
        // Scotty can't be beamed up by his own ability and Marooned stops the Bears: nothing to return
        checkPlayableAbility("no beam me up", 1, PhaseStep.POSTCOMBAT_MAIN, playerA, "Beam me up", false);

        setStrictChooseMode(true);
        setStopAt(1, PhaseStep.END_TURN);
        execute();

        assertGraveyardCount(playerA, "Lightning Bolt", 1);
    }

    @Test
    public void test_Lwaxana_TriggersTwiceWhileTapped() {
        addCard(Zone.BATTLEFIELD, playerA, "Lwaxana Troi, Charming Guest");
        addCard(Zone.BATTLEFIELD, playerA, "Seven of Nine");
        addCard(Zone.BATTLEFIELD, playerA, "Mountain", 3);
        addCard(Zone.BATTLEFIELD, playerA, "Plains", 3);
        addCard(Zone.HAND, playerA, "Boros Charm");

        activateAbility(1, PhaseStep.PRECOMBAT_MAIN, playerA, "{2}, {T}: Choose another target creature", "Seven of Nine");
        waitStackResolved(1, PhaseStep.PRECOMBAT_MAIN);
        castSpell(1, PhaseStep.PRECOMBAT_MAIN, playerA, "Boros Charm");
        setModeChoice(playerA, "2");
        setChoice(playerA, "Whenever you face a dilemma"); // order the two triggers

        setStrictChooseMode(true);
        setStopAt(1, PhaseStep.END_TURN);
        execute();

        assertHandCount(playerA, 2);
    }

    @Test
    public void test_Sulu_DrawsAfterEquipmentEntered() {
        addCard(Zone.BATTLEFIELD, playerA, "Sulu, Space Swashbuckler");
        addCard(Zone.HAND, playerA, "Combadge");
        addCard(Zone.BATTLEFIELD, playerA, "Island", 3);

        castSpell(1, PhaseStep.PRECOMBAT_MAIN, playerA, "Combadge");
        attack(1, playerA, "Sulu, Space Swashbuckler");

        setStrictChooseMode(true);
        setStopAt(1, PhaseStep.END_TURN);
        execute();

        assertHandCount(playerA, 1);
        assertLife(playerB, 18);
    }

    @Test
    public void test_Combadge_UnblockableWithAnotherCommunicator() {
        addCard(Zone.BATTLEFIELD, playerA, "Combadge");
        addCard(Zone.BATTLEFIELD, playerA, "Starfleet Communicator"); // another Communicator, equip {1}
        addCard(Zone.BATTLEFIELD, playerA, "Grizzly Bears");
        addCard(Zone.BATTLEFIELD, playerA, "Hill Giant");
        addCard(Zone.BATTLEFIELD, playerA, "Island", 4);
        addCard(Zone.BATTLEFIELD, playerB, "Wall of Stone");

        activateAbility(1, PhaseStep.PRECOMBAT_MAIN, playerA, "Equip {1}", "Grizzly Bears");
        waitStackResolved(1, PhaseStep.PRECOMBAT_MAIN);
        activateAbility(1, PhaseStep.PRECOMBAT_MAIN, playerA, "Equip {2}", "Hill Giant");
        waitStackResolved(1, PhaseStep.PRECOMBAT_MAIN);
        attack(1, playerA, "Hill Giant");
        block(1, playerB, "Wall of Stone", "Hill Giant");

        setStrictChooseMode(false);
        setStopAt(1, PhaseStep.END_TURN);
        execute();

        assertLife(playerB, 17);
    }

    @Test
    public void test_InfiniteDiversity_CopiesPerCreatureType() {
        // Federation: Grizzly Bears (Bear) and Hill Giant (Giant) are two creature types
        addCard(Zone.HAND, playerA, "Infinite Diversity");
        addCard(Zone.GRAVEYARD, playerA, "Lightning Bolt");
        addCard(Zone.BATTLEFIELD, playerA, "Grizzly Bears");
        addCard(Zone.BATTLEFIELD, playerA, "Hill Giant");
        addCard(Zone.BATTLEFIELD, playerA, "Mountain", 9);

        castSpell(1, PhaseStep.PRECOMBAT_MAIN, playerA, "Infinite Diversity", "Lightning Bolt");
        setChoice(playerA, true);
        addTarget(playerA, playerB);
        setChoice(playerA, true);
        addTarget(playerA, playerB);

        setStrictChooseMode(true);
        setStopAt(1, PhaseStep.END_TURN);
        execute();

        assertLife(playerB, 20 - 3 - 3);
        assertExileCount(playerA, "Lightning Bolt", 1);
        assertExileCount(playerA, "Infinite Diversity", 1);
    }

    @Test
    public void test_Nog_BecomesScout() {
        addCard(Zone.BATTLEFIELD, playerA, "Nog, Ambitious Cadet");
        addCard(Zone.BATTLEFIELD, playerA, "Forest");

        activateAbility(1, PhaseStep.PRECOMBAT_MAIN, playerA, "{1}: If");

        setStrictChooseMode(true);
        setStopAt(1, PhaseStep.END_TURN);
        execute();

        assertPowerToughness(playerA, "Nog, Ambitious Cadet", 3, 4);
    }
}
