package org.mage.test.serverside.deck;

import mage.cards.decks.DeckValidator;
import mage.deck.Modern;
import mage.deck.Pioneer;
import mage.deck.Standard;
import org.junit.Assert;
import org.junit.Test;
import org.mage.test.serverside.base.MageTestPlayerBase;

import java.util.ArrayList;
import java.util.List;

import static org.mage.test.serverside.deck.DeckValidationUtil.testDeckValid;

/**
 * Wizards' Banned and Restricted announcement of 30 November 2026: Pioneer unbans Amalia Benavides Aguirre and bans
 * Wildgrowth Walker, Badgermole Cub, Academic Dispute and Monstrous Rage; Modern bans Basking Broodscale and
 * Malevolent Rumble; Standard doesn't change.
 */
public class BannedAndRestricted20261130Test extends MageTestPlayerBase {

    private static boolean valid(DeckValidator validator, String card, String filler) {
        List<DeckValidationUtil.CardNameAmount> deck = new ArrayList<>();
        deck.add(new DeckValidationUtil.CardNameAmount(card, 4));
        deck.add(new DeckValidationUtil.CardNameAmount(filler, 56));
        return testDeckValid(validator, deck);
    }

    private static void assertLegal(DeckValidator validator, String card, String filler) {
        Assert.assertTrue(card + ": " + validator.getErrorsListInfo(), valid(validator, card, filler));
    }

    private static void assertBanned(DeckValidator validator, String card, String filler) {
        Assert.assertFalse(card + " must be rejected", valid(validator, card, filler));
        Assert.assertTrue(card + ": " + validator.getErrorsListInfo(),
                validator.getErrorsListInfo().contains(card + "=Banned"));
    }

    @Test
    public void pioneerUnbansAmaliaAndBansFourCards() {
        assertLegal(new Pioneer(), "Amalia Benavides Aguirre", "Plains");
        assertBanned(new Pioneer(), "Wildgrowth Walker", "Forest");
        assertBanned(new Pioneer(), "Badgermole Cub", "Forest");
        assertBanned(new Pioneer(), "Academic Dispute", "Mountain");
        assertBanned(new Pioneer(), "Monstrous Rage", "Mountain");
    }

    @Test
    public void modernBansBroodscaleAndRumble() {
        assertBanned(new Modern(), "Basking Broodscale", "Forest");
        assertBanned(new Modern(), "Malevolent Rumble", "Forest");
        // the Pioneer bans don't reach Modern
        assertLegal(new Modern(), "Wildgrowth Walker", "Forest");
        assertLegal(new Modern(), "Academic Dispute", "Mountain");
        assertLegal(new Modern(), "Amalia Benavides Aguirre", "Plains");
    }

    @Test
    public void standardIsUnchanged() {
        // Badgermole Cub and Monstrous Rage stay banned from earlier announcements; nothing else changes
        assertBanned(new Standard(), "Badgermole Cub", "Forest");
        assertBanned(new Standard(), "Monstrous Rage", "Mountain");
    }
}
