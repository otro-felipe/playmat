package org.mage.test.cards.abilities.keywords;

import mage.constants.PhaseStep;
import mage.constants.Zone;
import mage.counters.CounterType;
import org.junit.Test;
import org.mage.test.player.TestPlayer;
import org.mage.test.serverside.base.CardTestPlayerBase;

/**
 * Star Trek: you face a dilemma as you choose one or more modes for a spell or ability.
 *
 * @author Thoughtseize
 */
public class FaceADilemmaTest extends CardTestPlayerBase {

    // Choose one — Boros Charm deals 4 damage to target player or planeswalker; or permanents you control gain
    // indestructible until end of turn; or target creature gains double strike until end of turn.
    private static final String CHARM = "Boros Charm";

    @Test
    public void test_ModalSpell_IsADilemma() {
        // Whenever you face a dilemma, draw a card.
        addCard(Zone.BATTLEFIELD, playerA, "Seven of Nine");
        addCard(Zone.HAND, playerA, CHARM);
        addCard(Zone.BATTLEFIELD, playerA, "Mountain");
        addCard(Zone.BATTLEFIELD, playerA, "Plains");

        castSpell(1, PhaseStep.PRECOMBAT_MAIN, playerA, CHARM);
        setModeChoice(playerA, "2");

        setStrictChooseMode(true);
        setStopAt(1, PhaseStep.END_TURN);
        execute();

        assertGraveyardCount(playerA, CHARM, 1);
        assertHandCount(playerA, 1);
    }

    @Test
    public void test_NonModalSpell_IsNotADilemma() {
        addCard(Zone.BATTLEFIELD, playerA, "Melkotian Adjudicator");
        addCard(Zone.HAND, playerA, "Lightning Bolt");
        addCard(Zone.BATTLEFIELD, playerA, "Mountain");

        castSpell(1, PhaseStep.PRECOMBAT_MAIN, playerA, "Lightning Bolt", playerB);

        setStrictChooseMode(true);
        setStopAt(1, PhaseStep.END_TURN);
        execute();

        assertLife(playerB, 20 - 3);
        assertCounterCount(playerA, "Melkotian Adjudicator", CounterType.P1P1, 0);
    }

    @Test
    public void test_OpponentsDilemma_DoesNotCount() {
        addCard(Zone.BATTLEFIELD, playerA, "Melkotian Adjudicator");
        addCard(Zone.HAND, playerB, CHARM);
        addCard(Zone.BATTLEFIELD, playerB, "Mountain");
        addCard(Zone.BATTLEFIELD, playerB, "Plains");

        castSpell(2, PhaseStep.PRECOMBAT_MAIN, playerB, CHARM);
        setModeChoice(playerB, "2");

        setStrictChooseMode(true);
        setStopAt(2, PhaseStep.END_TURN);
        execute();

        assertGraveyardCount(playerB, CHARM, 1);
        assertCounterCount(playerA, "Melkotian Adjudicator", CounterType.P1P1, 0);
    }

    @Test
    public void test_ModalTriggeredAbility_IsADilemma() {
        // When Dr. McCoy enters, choose one — ...
        addCard(Zone.BATTLEFIELD, playerA, "Melkotian Adjudicator");
        addCard(Zone.HAND, playerA, "Dr. Leonard \"Bones\" McCoy");
        addCard(Zone.GRAVEYARD, playerA, "Grizzly Bears");
        addCard(Zone.BATTLEFIELD, playerA, "Forest", 3);

        castSpell(1, PhaseStep.PRECOMBAT_MAIN, playerA, "Dr. Leonard \"Bones\" McCoy");
        setModeChoice(playerA, "1");
        addTarget(playerA, "Grizzly Bears");

        setStrictChooseMode(true);
        setStopAt(1, PhaseStep.END_TURN);
        execute();

        assertHandCount(playerA, "Grizzly Bears", 1);
        assertCounterCount(playerA, "Melkotian Adjudicator", CounterType.P1P1, 1);
    }

    @Test
    public void test_Sisko_TokenForEachDilemma() {
        // At the beginning of your end step, create a 1/1 red Officer creature token for each dilemma you've faced this turn.
        addCard(Zone.BATTLEFIELD, playerA, "Captain Benjamin Sisko");
        addCard(Zone.HAND, playerA, CHARM, 2);
        addCard(Zone.BATTLEFIELD, playerA, "Mountain", 2);
        addCard(Zone.BATTLEFIELD, playerA, "Plains", 2);

        castSpell(1, PhaseStep.PRECOMBAT_MAIN, playerA, CHARM);
        setModeChoice(playerA, "2");
        waitStackResolved(1, PhaseStep.PRECOMBAT_MAIN);
        castSpell(1, PhaseStep.PRECOMBAT_MAIN, playerA, CHARM);
        setModeChoice(playerA, "2");

        setStrictChooseMode(true);
        setStopAt(2, PhaseStep.UPKEEP);
        execute();

        assertPermanentCount(playerA, "Officer Token", 2);
    }

    @Test
    public void test_Sisko_NoDilemma_NoTokens() {
        addCard(Zone.BATTLEFIELD, playerA, "Captain Benjamin Sisko");

        setStrictChooseMode(true);
        setStopAt(2, PhaseStep.UPKEEP);
        execute();

        assertPermanentCount(playerA, "Officer Token", 0);
    }

    @Test
    public void test_GabrielLorca_ReturnsFromGraveyard() {
        // Whenever you face a dilemma, you may pay {B}. If you do, return this card from your graveyard to your hand.
        addCard(Zone.GRAVEYARD, playerA, "Gabriel Lorca, Mirror Menace");
        addCard(Zone.HAND, playerA, CHARM);
        addCard(Zone.BATTLEFIELD, playerA, "Mountain");
        addCard(Zone.BATTLEFIELD, playerA, "Plains");
        addCard(Zone.BATTLEFIELD, playerA, "Swamp");

        castSpell(1, PhaseStep.PRECOMBAT_MAIN, playerA, CHARM);
        setModeChoice(playerA, "2");
        setChoice(playerA, true); // pay {B}

        setStrictChooseMode(true);
        setStopAt(1, PhaseStep.END_TURN);
        execute();

        assertHandCount(playerA, "Gabriel Lorca, Mirror Menace", 1);
        assertTappedCount("Swamp", true, 1);
    }

    @Test
    public void test_ElimGarak_Drain() {
        addCard(Zone.BATTLEFIELD, playerA, "Elim Garak, Simple Tailor");
        addCard(Zone.BATTLEFIELD, playerA, "Obsidian Order Operative");
        addCard(Zone.HAND, playerA, CHARM);
        addCard(Zone.BATTLEFIELD, playerA, "Mountain");
        addCard(Zone.BATTLEFIELD, playerA, "Plains");

        castSpell(1, PhaseStep.PRECOMBAT_MAIN, playerA, CHARM);
        setModeChoice(playerA, "2");
        setChoice(playerA, "Whenever you face a dilemma, each opponent loses 2 life"); // order triggers

        setStrictChooseMode(true);
        setStopAt(1, PhaseStep.END_TURN);
        execute();

        assertLife(playerB, 20 - 2 - 1);
        assertLife(playerA, 20 + 2 + 1);
    }

    @Test
    public void test_JettReno_DilemmaCounterAndTapTrigger() {
        // Whenever Jett Reno becomes tapped, surveil 1. If her power is 4 or greater, instead draw a card.
        addCard(Zone.BATTLEFIELD, playerA, "Jett Reno, Problem Solver"); // 1/2
        addCard(Zone.HAND, playerA, CHARM);
        addCard(Zone.BATTLEFIELD, playerA, "Mountain");
        addCard(Zone.BATTLEFIELD, playerA, "Plains");
        skipInitShuffling();
        addCard(Zone.LIBRARY, playerA, "Island", 3);

        castSpell(1, PhaseStep.PRECOMBAT_MAIN, playerA, CHARM);
        setModeChoice(playerA, "2");

        attack(3, playerA, "Jett Reno, Problem Solver");
        addTarget(playerA, "Island"); // surveil 1: put the top Island into the graveyard

        setStrictChooseMode(true);
        setStopAt(3, PhaseStep.END_TURN);
        execute();

        assertCounterCount(playerA, "Jett Reno, Problem Solver", CounterType.P1P1, 1);
        assertLife(playerB, 20 - 2);
        assertGraveyardCount(playerA, "Island", 1);
    }

    @Test
    public void test_TellMeWhatYouSee_OpponentRefuses() {
        // When this enchantment enters, target opponent may have you draw a card. If they don't, they lose 4 life and you surveil 1.
        addCard(Zone.HAND, playerA, "Tell Me What You See");
        addCard(Zone.BATTLEFIELD, playerA, "Swamp", 2);

        castSpell(1, PhaseStep.PRECOMBAT_MAIN, playerA, "Tell Me What You See");
        addTarget(playerA, playerB);
        setChoice(playerB, false); // don't let A draw
        addTarget(playerA, TestPlayer.TARGET_SKIP); // surveil: keep on top

        setStrictChooseMode(true);
        setStopAt(1, PhaseStep.END_TURN);
        execute();

        assertLife(playerB, 20 - 4);
        assertHandCount(playerA, 0);
    }
}
