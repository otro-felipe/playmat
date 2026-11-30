package org.mage.test.serverside.deck;

import mage.cards.Card;
import mage.cards.repository.CardInfo;
import mage.cards.repository.CardRepository;
import mage.deck.Pioneer;
import org.junit.Assert;
import org.junit.Test;
import org.mage.test.serverside.base.MageTestPlayerBase;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.ObjectInputStream;
import java.io.ObjectOutputStream;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;

import static org.mage.test.serverside.deck.DeckValidationUtil.testDeckValid;

/**
 * The Pioneer cards the 28 November 2026 catalog audit found missing (catalog-audit/2026-11-28/after/pioneer.json):
 * every paper printing of each one resolves by set and collector number, the card can be made and has rules text,
 * and a deck with it is legal in Pioneer. Trait Doctoring is the one card left out (text-changing effects aren't
 * supported by the engine).
 *
 * @author Thoughtseize
 */
public class PioneerMissingCards20261130Test extends MageTestPlayerBase {

    private static final String[][] PRINTINGS = {
            {"All Good Things...", "TRK", "226"},
            {"Bifur, Melodic Rider", "HOB", "147"},
            {"Blastoneuron", "TRK", "96"},
            {"Borg Cube", "TRK", "227"},
            {"Borg Cube", "TRK", "475"},
            {"Borg Cube", "TRK", "555"},
            {"Brad Boimler, Eager Ensign", "TRK", "5"},
            {"Branching Timeline", "TRK", "185"},
            {"Branching Timeline", "TRK", "466"},
            {"Brazen Bluff", "TRK", "140"},
            {"Brazen Bluff", "TRK", "462"},
            {"Captain Benjamin Sisko", "TRK", "344"},
            {"Captain Benjamin Sisko", "TRK", "6"},
            {"Combadge", "TRK", "260"},
            {"Dathon, His Heart Open", "TRK", "233"},
            {"Dathon, His Heart Open", "TRK", "388"},
            {"Dathon, His Heart Open", "TRK", "522"},
            {"Death Is Irrelevant", "TRK", "102"},
            {"Death Is Irrelevant", "TRK", "362"},
            {"Death Is Irrelevant", "TRK", "375"},
            {"Death Is Irrelevant", "TRK", "509"},
            {"Dominion Infiltration", "TRK", "147"},
            {"Dominion Infiltration", "TRK", "349"},
            {"Dominion Infiltration", "TRK", "380"},
            {"Dominion Infiltration", "TRK", "514"},
            {"Dominion Saboteur", "TRK", "345"},
            {"Dominion Saboteur", "TRK", "54"},
            {"Dr. Leonard \"Bones\" McCoy", "TRK", "197"},
            {"Dr. Leonard \"Bones\" McCoy", "TRK", "329"},
            {"Dr. Leonard \"Bones\" McCoy", "TRK", "421"},
            {"Dr. Leonard \"Bones\" McCoy", "TRK", "545"},
            {"Dr. Leonard \"Bones\" McCoy", "TRK", "558"},
            {"Dr. McCoy, Surly Surgeon", "TRK", "14"},
            {"Dr. McCoy, Surly Surgeon", "TRK", "402"},
            {"Dr. McCoy, Surly Surgeon", "TRK", "526"},
            {"Elim Garak, Simple Tailor", "TRK", "106"},
            {"Elim Garak, Simple Tailor", "TRK", "456"},
            {"Ensign Pavel Chekov", "TRK", "409"},
            {"Ensign Pavel Chekov", "TRK", "533"},
            {"Ensign Pavel Chekov", "TRK", "57"},
            {"Erica Ortegas, Plucky Pilot", "TRK", "149"},
            {"Exploratory Mission", "TRK", "150"},
            {"First Contact", "TRK", "199"},
            {"Gabriel Lorca, Mirror Menace", "TRK", "108"},
            {"Galion, Elvenking's Butler", "HOB", "125"},
            {"Genesis Device", "TRK", "200"},
            {"Genesis Device", "TRK", "422"},
            {"Genesis Device", "TRK", "546"},
            {"Gollum, Riddle Master", "HOB", "241"},
            {"Gollum, Riddle Master", "HOB", "277"},
            {"Gollum, Riddle Master", "HOB", "70"},
            {"Gowron, Eager for Battle", "TRK", "237"},
            {"Gowron, Eager for Battle", "TRK", "433"},
            {"Gowron, Eager for Battle", "TRK", "443"},
            {"Gray and Adira, Forever Joined", "TRK", "238"},
            {"Gul Dukat, Colonial Prefect", "TRK", "113"},
            {"Gul Dukat, Colonial Prefect", "TRK", "459"},
            {"Gwyndala, the Progeny", "TRK", "450"},
            {"Gwyndala, the Progeny", "TRK", "450+"},
            {"Gwyndala, the Progeny", "TRK", "61"},
            {"H.M.S. Bounty, Unlikely Timeship", "TRK", "451"},
            {"H.M.S. Bounty, Unlikely Timeship", "TRK", "551"},
            {"H.M.S. Bounty, Unlikely Timeship", "TRK", "63"},
            {"Heirloom Epic", "BLB", "246"},
            {"Holo-Engineer", "TRK", "201"},
            {"Holo-Engineer", "TRK", "470"},
            {"Infinite Diversity", "TRK", "153"},
            {"Infinite Diversity", "TRK", "361"},
            {"Infinite Diversity", "TRK", "382"},
            {"Infinite Diversity", "TRK", "516"},
            {"Isolinear Processor", "TRK", "266"},
            {"Jadzia Dax, Living Legacy", "TRK", "204"},
            {"Jadzia Dax, Living Legacy", "TRK", "352"},
            {"Jett Reno, Problem Solver", "TRK", "67"},
            {"Kai Winn, Faithless Leader", "TRK", "118"},
            {"Kai Winn, Faithless Leader", "TRK", "460"},
            {"Khan, Vengeful Heart", "TRK", "119"},
            {"Khan, Vengeful Heart", "TRK", "416"},
            {"Khan, Vengeful Heart", "TRK", "540"},
            {"Lorehold, the Historian", "SOS", "201"},
            {"Lorehold, the Historian", "SOS", "284"},
            {"Lt. Cmdr. Geordi La Forge", "TRK", "1706"},
            {"Lt. Cmdr. Geordi La Forge", "TRK", "372"},
            {"Lt. Cmdr. Geordi La Forge", "TRK", "506"},
            {"Lt. Cmdr. Geordi La Forge", "TRK", "70"},
            {"Lwaxana Troi, Charming Guest", "TRK", "157"},
            {"Lwaxana Troi, Charming Guest", "TRK", "464"},
            {"Marooned", "TRK", "72"},
            {"Melkotian Adjudicator", "TRK", "73"},
            {"Miles O'Brien, Transporter Ops", "TRK", "24"},
            {"Miles O'Brien, Transporter Ops", "TRK", "447"},
            {"Mirror Universe Intrusion", "TRK", "248"},
            {"Mirror Universe Intrusion", "TRK", "354"},
            {"Mirror Universe Intrusion", "TRK", "424"},
            {"Mirror Universe Intrusion", "TRK", "548"},
            {"Nog, Ambitious Cadet", "TRK", "249"},
            {"Nog, Ambitious Cadet", "TRK", "351"},
            {"Nyota Uhura, Communications", "PF26", "19"},
            {"Nyota Uhura, Communications", "TRK", "327"},
            {"Nyota Uhura, Communications", "TRK", "358"},
            {"Nyota Uhura, Communications", "TRK", "412"},
            {"Nyota Uhura, Communications", "TRK", "536"},
            {"Nyota Uhura, Communications", "TRK", "75"},
            {"Obsidian Order Operative", "TRK", "120"},
            {"Old Fat Spider Can't See Me", "HOB", "50"},
            {"Overflow Submatrix", "TRK", "122"},
            {"Overflow Submatrix", "TRK", "377"},
            {"Overflow Submatrix", "TRK", "511"},
            {"Peace in Our Time", "TRK", "27"},
            {"Peace in Our Time", "TRK", "367"},
            {"Peace in Our Time", "TRK", "501"},
            {"Q, Stacking the Deck", "TRK", "165"},
            {"Q, Stacking the Deck", "TRK", "383"},
            {"Q, Stacking the Deck", "TRK", "517"},
            {"Quark, Humble Proprietor", "TRK", "166"},
            {"Quark, Humble Proprietor", "TRK", "347"},
            {"Rhovanion Rampager", "HOB", "298"},
            {"Rhovanion Rampager", "HOB", "82"},
            {"Roads Go Ever, Ever On", "HOB", "25"},
            {"Rules of Acquisition", "TRK", "78"},
            {"Rutherford, Upgraded Ensign", "TRK", "32"},
            {"Scotty, Miracle Worker", "TRK", "328"},
            {"Scotty, Miracle Worker", "TRK", "413"},
            {"Scotty, Miracle Worker", "TRK", "537"},
            {"Scotty, Miracle Worker", "TRK", "79"},
            {"Secret of Bloodbending", "TLA", "337"},
            {"Secret of Bloodbending", "TLA", "69"},
            {"Seven of Nine", "TRK", "252"},
            {"Seven of Nine", "TRK", "343"},
            {"Silvan Reveler", "HOB", "163"},
            {"Species 8472", "TRK", "214"},
            {"Sulu, Space Swashbuckler", "TRK", "356"},
            {"Sulu, Space Swashbuckler", "TRK", "37"},
            {"Sulu, Space Swashbuckler", "TRK", "407"},
            {"Sulu, Space Swashbuckler", "TRK", "531"},
            {"Supper for Spiders", "HOB", "300"},
            {"Supper for Spiders", "HOB", "86"},
            {"Targ Wrangler", "TRK", "175"},
            {"Tasha Yar, Out of Time", "TRK", "176"},
            {"Tasha Yar, Out of Time", "TRK", "384"},
            {"Tasha Yar, Out of Time", "TRK", "518"},
            {"Tell Me What You See", "TRK", "132"},
            {"Temporal Conqueror", "TRK", "219"},
            {"The Caretaker", "TRK", "449"},
            {"The Caretaker", "TRK", "47"},
            {"The Holodeck", "TRK", "265"},
            {"The Holodeck", "TRK", "346"},
            {"The Inner Light", "TRK", "241"},
            {"The Measure of a Man", "TRK", "23"},
            {"The Needs of the Many", "TRK", "25"},
            {"The Needs of the Many", "TRK", "405"},
            {"The Needs of the Many", "TRK", "529"},
            {"The Wrath of Khan", "TRK", "181"},
            {"Those Old Scientists", "TRK", "86"},
            {"Uncover the Moon-Letters", "HOB", "293"},
            {"Uncover the Moon-Letters", "HOB", "57"},
            {"Vulcan Mind-Meld", "TRK", "88"},
            {"Will Riker, First in the Field", "TRK", "179"},
            {"Will Riker, First in the Field", "TRK", "385"},
            {"Will Riker, First in the Field", "TRK", "519"},
            {"Worf, Intelligence Contractor", "TRK", "180"},
            {"Worf, Intelligence Contractor", "TRK", "431"},
            {"Worf, Intelligence Contractor", "TRK", "441"},
            {"Zefram Cochrane, Warp Pioneer", "TRK", "90"},
    };

    @Test
    public void everyPrintingResolvesAndTheCardCanBeMade() {
        List<String> problems = new ArrayList<>();
        for (String[] printing : PRINTINGS) {
            CardInfo info = CardRepository.instance.findCard(printing[1], printing[2]);
            if (info == null) {
                problems.add(printing[0] + " " + printing[1] + ":" + printing[2] + " not found");
                continue;
            }
            if (!printing[0].equals(info.getName())) {
                problems.add(printing[1] + ":" + printing[2] + " is " + info.getName() + ", expected " + printing[0]);
                continue;
            }
            Card card = info.createCard();
            if (card == null) {
                problems.add(printing[0] + " can't be made");
            } else if (card.getRules().isEmpty() && !card.isLand()) {
                problems.add(printing[0] + " has no rules text");
            } else if (!survivesSnapshot(card)) {
                problems.add(printing[0] + " doesn't survive a serialization round trip");
            }
        }
        Assert.assertEquals("printings", new ArrayList<>(), problems);
    }

    @Test
    public void everyCardIsLegalInPioneer() {
        Set<String> names = new LinkedHashSet<>();
        for (String[] printing : PRINTINGS) {
            names.add(printing[0]);
        }
        Assert.assertEquals(79, names.size());
        List<String> problems = new ArrayList<>();
        for (String name : names) {
            Pioneer validator = new Pioneer();
            List<DeckValidationUtil.CardNameAmount> deck = new ArrayList<>();
            deck.add(new DeckValidationUtil.CardNameAmount(name, 1));
            deck.add(new DeckValidationUtil.CardNameAmount("Island", 59));
            if (!testDeckValid(validator, deck)) {
                problems.add(name + ": " + validator.getErrorsListInfo());
            }
        }
        Assert.assertEquals("Pioneer legality", new ArrayList<>(), problems);
    }

    /** game snapshots (rollback, recovery checkpoints, replays) serialize cards */
    private static boolean survivesSnapshot(Card card) {
        try {
            ByteArrayOutputStream bytes = new ByteArrayOutputStream();
            try (ObjectOutputStream out = new ObjectOutputStream(bytes)) {
                out.writeObject(card);
            }
            try (ObjectInputStream in = new ObjectInputStream(new ByteArrayInputStream(bytes.toByteArray()))) {
                Card restored = (Card) in.readObject();
                return restored.getClass() == card.getClass() && restored.getId().equals(card.getId());
            }
        } catch (Exception e) {
            return false;
        }
    }
}
